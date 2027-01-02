// Saved conversations: what is on the disk after every step, and what comes back from it whatever happened in between.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { Message } from "@agent-harness/core/types.ts";
import { removeDir, tmp } from "../../core/test/helpers.ts";
import { listSessions, readSession, saveSession, scanSessions, sessionsDir, settleSession, type SavedSession } from "../src/session/store.ts";

const homes: string[] = [];
afterEach(() => homes.splice(0).forEach(removeDir));

const user = (text: string): Message => ({ role: "user", text });
const call = (id: string, command: string): Message => ({ role: "assistant", text: "", toolCalls: [{ id, name: "bash", input: { command } }] });
const result = (id: string, output: string): Message => ({ role: "tool", results: [{ id, name: "bash", output, isError: false }] });
const answer = (text: string): Message => ({ role: "assistant", text, toolCalls: [] });

/** One conversation on its own disk. `save` is what a session does; the file can be changed behind its back. */
function desk() {
  const home = tmp("keyser-store-");
  homes.push(home);
  const env = { KEYSER_HOME: home };
  const cwd = "/work/app";
  const dir = sessionsDir(cwd, env);
  let clock = Date.parse("2026-01-01T00:00:00Z");
  const talk: SavedSession = { id: "one", cwd, model: "lab/small", updated: "", title: "fix it", messages: [], said: [] };
  return {
    env, cwd, dir, talk,
    path: join(dir, "one.json"),
    steps: join(dir, "one.steps"),
    save: (working = false) => saveSession({ ...talk, updated: new Date((clock += 1000)).toISOString() }, env, { working }),
    read: () => readSession(cwd, "one", env),
  };
}

test("each step adds a line and leaves the whole file alone, and the end of the work folds them together", () => {
  const d = desk();
  d.talk.messages.push(user("fix it"));
  d.talk.said!.push("fix it");
  expect(d.save(true)).toBe("saved");
  const whole = statSync(d.path).mtimeMs;
  for (let i = 0; i < 3; i++) {
    d.talk.messages.push(call(`c${i}`, "ls"));
    d.save(true);
    d.talk.messages.push(result(`c${i}`, "a.txt"));
    d.save(true);
    // Asked to save when nothing is new, it does not touch the disk.
    const before = statSync(d.steps).size;
    d.save(true);
    expect(statSync(d.steps).size).toBe(before);
  }
  expect(statSync(d.path).mtimeMs).toBe(whole);
  expect(readFileSync(d.steps, "utf8").trim().split("\n")).toHaveLength(7);

  d.talk.messages.push(answer("Fixed."));
  d.save();
  expect(existsSync(d.steps)).toBe(false);
  const back = d.read()!;
  expect(back.messages).toEqual(d.talk.messages);
  expect(back.working).toBeUndefined();
  expect(JSON.parse(readFileSync(d.path, "utf8")).messages).toHaveLength(8);
});

test("work that was cut off comes back with every step, an answer for every call, and what was typed meanwhile", () => {
  const d = desk();
  d.talk.messages.push(user("rules\n\nfix it"));
  d.talk.said!.push("fix it");
  d.save(true);
  d.talk.messages.push(call("c1", "ls"), result("c1", "a.txt"));
  d.save(true);
  d.talk.said!.push("mind the tests");
  d.save(true);
  d.talk.messages.push(user("mind the tests"), call("c2", "bun test"));
  d.talk.said!.push("and hurry");
  d.save(true);
  // The power went as the next line was being written.
  writeFileSync(d.steps, `${readFileSync(d.steps, "utf8")}{"m":{"role":"tool","resu`);

  expect(listSessions(d.cwd, d.env)).toMatchObject([{ id: "one", title: "fix it", working: { live: false } }]);
  const back = d.read()!;
  expect(back.working?.live).toBe(false);
  expect(back.said).toEqual(["fix it", "mind the tests", "and hurry"]);
  expect(back.messages.slice(0, 5)).toEqual(d.talk.messages);
  // A provider refuses a conversation with a call that has no result.
  expect(back.messages[5]).toMatchObject({ role: "tool", results: [{ id: "c2", isError: true }] });
  // Typed, never delivered: it is said again rather than lost. What had arrived is not said twice.
  expect(back.messages.slice(6)).toEqual([{ role: "user", text: "and hurry", typed: "and hurry", during: true }]);

  // Carrying on saves the whole with the steps in it, and from there on adds to it again.
  d.talk.messages = [...back.messages, user("carry on")];
  d.talk.said = [...back.said!, "carry on"];
  expect(d.save(true)).toBe("saved");
  d.talk.messages.push(answer("Done."));
  expect(d.save(true)).toBe("saved");
  expect(d.read()!.messages).toEqual(d.talk.messages);
});

test("cut-off work that is let go is kept and not called cut off any more", () => {
  const d = desk();
  d.talk.messages.push(user("fix it"));
  d.save(true);
  d.talk.messages.push(call("c1", "ls"), result("c1", "a.txt"));
  d.save(true);
  settleSession(d.cwd, "one", d.env);
  expect(listSessions(d.cwd, d.env)[0]!.working).toBeUndefined();
  expect(d.read()!.messages).toEqual(d.talk.messages);
});

test("a conversation another window has saved, or is working on, is not written over", () => {
  const d = desk();
  d.talk.messages.push(user("apples"));
  d.save();
  // Touched and not changed, as a backup does.
  utimesSync(d.path, new Date(), new Date());
  expect(d.save()).toBe("saved");
  // The other window adds a message and saves.
  const other = JSON.parse(readFileSync(d.path, "utf8")) as SavedSession;
  other.messages.push(answer("one"), user("bananas"), answer("two"));
  writeFileSync(d.path, JSON.stringify({ ...other, updated: "2026-02-01T00:00:00.000Z" }));
  d.talk.messages.push(user("cherries"));
  expect(d.save(true)).toBe("taken");
  expect(d.save()).toBe("taken");
  expect((JSON.parse(readFileSync(d.path, "utf8")) as SavedSession).messages).toHaveLength(4);

  // Read again, it can be carried on, until the other window starts to work on it.
  const back = d.read()!;
  d.talk.messages = back.messages;
  const running = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"]);
  try {
    writeFileSync(d.steps, JSON.stringify({ base: back.updated, since: new Date().toISOString(), pid: running.pid, host: hostname() }) + "\n");
    expect(listSessions(d.cwd, d.env)[0]!.working?.live).toBe(true);
    expect(d.save()).toBe("taken");
    // Also when it was opened while that work was going on already.
    expect(d.read()!.working?.live).toBe(true);
    expect(d.save()).toBe("taken");
    expect(existsSync(d.steps)).toBe(true);
  } finally {
    running.kill();
  }
});

test("a summary or a way back changes what was said before, so the whole is written again", () => {
  const d = desk();
  d.talk.messages.push(user("fix it"), call("c1", "ls"), result("c1", "a.txt"));
  d.save(true);
  d.talk.messages.splice(0, 3, user("summary so far"));
  d.save(true);
  d.talk.messages.push(call("c2", "ls"));
  d.save(true);
  d.talk.messages.push(result("c2", "b.txt"));
  d.save(true);
  expect(d.read()!.messages).toEqual(d.talk.messages);
  d.talk.messages.length = 1;
  d.talk.messages.push(call("c3", "ls"), result("c3", "c.txt"), answer("ok"));
  d.save(true);
  expect(d.read()!.messages).toEqual(d.talk.messages);
});

test("a damaged file gives way to the copy from one save earlier, which the next save does not throw away", () => {
  const d = desk();
  d.talk.messages.push(user("one"), answer("1"));
  d.save();
  const first = d.talk.messages.length;
  d.talk.messages.push(user("two"), answer("2"));
  d.save();
  expect(d.read()!.copyFrom).toBeUndefined();
  const whole = readFileSync(d.path, "utf8");
  for (const broken of ["", whole.slice(0, whole.length / 2), "\0".repeat(whole.length), whole.replace('"role":"assistant"', '"role":"assis')]) {
    writeFileSync(d.path, broken);
    expect(scanSessions(d.cwd, d.env)).toMatchObject({ sessions: [{ id: "one", title: "fix it" }], damaged: [] });
    const back = d.read()!;
    expect(back.messages).toHaveLength(first);
    expect(back.copyFrom).toBe("2026-01-01T00:00:01.000Z");
  }
  d.talk.messages = [...d.read()!.messages, user("again")];
  expect(d.save()).toBe("saved");
  expect(d.read()!.messages).toHaveLength(first + 1);
  expect((JSON.parse(readFileSync(`${d.path}.bak`, "utf8")) as SavedSession).messages).toHaveLength(first);
});

test("a list is made without reading the messages, and names the files that cannot be read", () => {
  const d = desk();
  d.talk.messages.push(user("one"));
  // A title can hold anything a person types.
  d.talk.title = 'say ","messages":[ and "quote" it \\';
  d.save();
  writeFileSync(d.path, readFileSync(d.path, "utf8").replace('{"role":"user","text":"one"}', "x".repeat(100_000)));
  writeFileSync(join(d.dir, "two.json"), "{");
  // As an older version or a person's own editor would leave it.
  writeFileSync(join(d.dir, "old.json"), JSON.stringify({ messages: [user("hi")], title: "old", updated: "2020-01-01T00:00:00Z", model: "lab/small", cwd: d.cwd, id: "old" }, null, 2));
  const found = scanSessions(d.cwd, d.env);
  expect(found.sessions.map((s) => [s.id, s.title])).toEqual([["one", d.talk.title], ["old", "old"]]);
  expect(found.damaged).toEqual([join(d.dir, "two.json")]);
  expect(d.read()).toBeUndefined();
  expect(readSession(d.cwd, "old", d.env)!.messages).toEqual([user("hi")]);
});

test("a save that cannot be finished leaves the last good one, and the next one that can holds everything", () => {
  const d = desk();
  d.talk.messages.push(user("one"));
  d.save(true);
  d.talk.messages.push(answer("1"));
  d.save(true);
  // Half a line, as a full disk leaves it, and then room again.
  writeFileSync(d.steps, `${readFileSync(d.steps, "utf8")}{"m":{"ro`);
  expect(d.read()!.messages).toEqual([user("one"), answer("1")]);
  d.talk.messages.push(user("two"));
  expect(d.save()).toBe("saved");
  expect(d.read()!.messages).toHaveLength(3);
  expect(readdirSync(d.dir).sort()).toEqual(["one.json", "one.json.bak"]);
});
