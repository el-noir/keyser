// Things that die or hang while a conversation is at work, with the real programs: what was asked, done and said is
// still there, the person is told in a sentence, and the conversation can be carried on.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HubEvent, LiveChat } from "../../packages/protocol/src/hub.ts";
import type { ChatEvent, Item } from "../../packages/protocol/src/messages.ts";
import { app } from "../support/app.ts";
import { desk } from "../support/keyser.ts";

const WINDOWS = process.platform === "win32";

/** A model that does what the test says, one entry per request. `hold` leaves the answer unfinished after what it says, and `cut` ends it there. */
interface Move {
  say?: string;
  tool?: { name: string; input: unknown };
  hold?: boolean;
  cut?: boolean;
  fail?: string;
}
function slowModel() {
  const moves: Move[] = [];
  const asked: string[] = [];
  const line = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      if (req.method === "GET") return Response.json({ data: [{ id: "small" }] });
      asked.push(await req.text());
      const { say, tool, hold, cut, fail } = moves.shift() ?? { say: "ok" };
      if (fail) return Response.json({ error: { message: fail } }, { status: 400 });
      const body = [
        ...(say ? [line({ choices: [{ delta: { content: say } }] })] : []),
        ...(tool ? [line({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${asked.length}`, function: { name: tool.name, arguments: JSON.stringify(tool.input) } }] } }] })] : []),
        ...(hold || cut ? [] : [line({ choices: [{ delta: {}, finish_reason: tool ? "tool_calls" : "stop" }] }), line({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 20 } })]),
      ].join("");
      return new Response(new ReadableStream({ start: (c) => (c.enqueue(body), hold ? undefined : c.close()) }), { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, asked, will: (...next: Move[]) => void moves.push(...next), stop: () => server.stop(true) };
}

let d: ReturnType<typeof desk>;
let model: ReturnType<typeof slowModel>;
let folder: string;
beforeEach(() => {
  d = desk();
  model = slowModel();
  folder = realpathSync.native(d.project);
  writeFileSync(join(d.home, "providers.json"), JSON.stringify({ lab: { wire: "openai", baseUrl: model.url } }));
  writeFileSync(join(d.home, "config.json"), JSON.stringify({ model: "lab/small", sandbox: "off", gate: "off", approvals: "full-auto" }));
});
afterEach(() => {
  model.stop();
  d.close();
});

function hubOf() {
  const hub = app(d, ["hub"]);
  const events = hub.events as unknown as HubEvent[];
  const of = (chat: string) => events.flatMap((e): ChatEvent[] => (e.type === "chat" && e.chat === chat ? [e.event] : []));
  const until = async <T>(what: string, look: () => T | undefined | false): Promise<T> => {
    for (let i = 0; i < 600; i++) {
      const found = look();
      if (found) return found;
      await Bun.sleep(50);
    }
    throw new Error(`Never saw ${what}. Events: ${JSON.stringify(events).slice(-2500)}`);
  };
  const open = async (session?: string) => {
    const chat = await hub.call<string>("open", { folder, ...(session ? { session } : {}) });
    await until("the conversation opening", () => of(chat).some((e) => e.type === "ready" || e.type === "failed"));
    return chat;
  };
  return {
    ...hub, of, until, open,
    live: () => events.findLast((e) => e.type === "live")?.chats ?? ([] as LiveChat[]),
    say: (chat: string, text: string) => hub.call("call", { chat, method: "send", params: { text } }),
    ready: (chat: string) => of(chat).filter((e) => e.type === "ready"),
    /** What a screen that looks now is shown. */
    async shown(chat: string): Promise<Item[]> {
      await hub.call("detach", { chat });
      const before = of(chat).length;
      await hub.call("attach", { chat });
      return (of(chat)[before] as Extract<ChatEvent, { type: "ready" }>).items;
    },
  };
}

/** The programs of this test's conversations. */
const programs = (words = "serve chat") =>
  Bun.spawnSync(["ps", "-A", "-o", "pid=,args="]).stdout.toString().split("\n").filter((l) => l.includes(words) && l.includes(folder)).map((l) => Number(l.trim().split(/\s+/)[0]));

const brief = (items: Item[]) => items.map((i) => (i.kind === "step" ? `${i.step.tool} ${i.step.state}` : i.kind === "receipt" ? "receipt" : `${i.kind}: ${i.text}`));

test.skipIf(WINDOWS)("a conversation whose program is killed in the middle of an answer comes back with all of it, and the one beside it is not touched", async () => {
  const hub = hubOf();
  const other = await hub.open();
  const [otherProgram] = programs();
  model.will({ say: "Hello." });
  await hub.say(other, "hi");
  await hub.until("the other answer", () => hub.of(other).some((e) => e.type === "idle"));
  const chat = await hub.open();
  model.will({ tool: { name: "write", input: { path: "a.txt", content: "a\n" } } }, { say: "The first half of the answer", hold: true });
  await hub.say(chat, "make it");
  await hub.until("the half answer", () => hub.of(chat).some((e) => e.type === "delta"));
  const before = hub.of(other).length;
  process.kill(programs().find((pid) => pid !== otherProgram)!, "SIGKILL");
  await hub.until("the conversation again", () => hub.ready(chat).length === 2);
  await hub.until("a word about it", () => hub.of(chat).some((e) => e.type === "item" && e.item.kind === "note"));
  const items = await hub.shown(chat);
  expect(brief(items)).toEqual(["user: make it", "write ok", "text: The first half of the answer", expect.stringMatching(/^note: The work was cut off\. The Keyser engine stopped\..* everything up to then is kept\.$/)]);
  expect(hub.live().find((c) => c.chat === chat)).toMatchObject({ since: null, ended: "cut", title: "make it" });
  expect(hub.of(other)).toHaveLength(before);
  expect(programs()).toContain(otherProgram!);
  // Looked at and closed again, without a word said, it still has all of it the next time.
  const { session } = hub.live().find((c) => c.chat === chat)!;
  await hub.call("close", { chat });
  const again = await hub.open(session);
  expect(brief(await hub.shown(again)).slice(0, 3)).toEqual(["user: make it", "write ok", "text: The first half of the answer"]);
  model.will({ say: "The rest." });
  await hub.say(again, "carry on");
  await hub.until("the rest", () => hub.of(again).some((e) => e.type === "idle"));
  // The model is told everything too, the half answer included.
  expect(model.asked.at(-1)).toContain("The first half of the answer");
  expect(model.asked.at(-1)).toContain("make it");
  await hub.close();
}, 60_000);

test.skipIf(WINDOWS)("an answer that broke off and was begun again comes back as its second try alone", async () => {
  const hub = hubOf();
  const chat = await hub.open();
  model.will({ say: "The first try", cut: true }, { say: "The second try", hold: true });
  await hub.say(chat, "explain it");
  await hub.until("the second try", () => model.asked.length === 2 && hub.of(chat).some((e) => e.type === "delta" && e.text.includes("second")));
  process.kill(programs()[0]!, "SIGKILL");
  await hub.until("a word about it", () => hub.of(chat).some((e) => e.type === "item" && e.item.kind === "note"));
  expect(brief(await hub.shown(chat)).slice(0, 2)).toEqual(["user: explain it", "text: The second try"]);
  await hub.close();
}, 60_000);

test.skipIf(WINDOWS)("what was typed into an answer, and the answer above it, are there after the program dies a moment later", async () => {
  const hub = hubOf();
  const chat = await hub.open();
  model.will({ say: "Let me look.", tool: { name: "bash", input: { command: "echo hi" } } }, { say: "It says", hold: true });
  await hub.say(chat, "look");
  await hub.until("the second answer", () => hub.of(chat).some((e) => e.type === "delta" && e.text.includes("It says")));
  await hub.say(chat, "and the tests");
  process.kill(programs()[0]!, "SIGKILL");
  await hub.until("a word about it", () => hub.of(chat).some((e) => e.type === "item" && e.item.kind === "note"));
  expect(brief(await hub.shown(chat)).slice(0, 5)).toEqual(["user: look", "text: Let me look.", "bash ok", "text: It says", "user: and the tests"]);
  await hub.close();
}, 60_000);

test.skipIf(WINDOWS)("a program that dies twice in a row leaves no step that looks as if it still ran", async () => {
  const hub = hubOf();
  const chat = await hub.open();
  const work = { tool: { name: "bash", input: { command: "sleep 30" } } };
  model.will(work, work);
  for (const nth of [1, 2]) {
    await hub.say(chat, "wait for it");
    await hub.until("the step", () => hub.of(chat).filter((e) => e.type === "item" && e.item.kind === "step").length === nth);
    process.kill(programs()[0]!, "SIGKILL");
    await hub.until("what came of it", () => (nth === 1 ? hub.of(chat).some((e) => e.type === "item" && e.item.kind === "note") : hub.of(chat).some((e) => e.type === "failed")));
  }
  expect(hub.of(chat).slice(-2)).toMatchObject([{ type: "step", step: { state: "failed" } }, { type: "failed" }]);
  expect(brief(await hub.shown(chat)).at(-1)).toBe("bash failed");
  await hub.close();
}, 60_000);

test.skipIf(WINDOWS)("the very first message is kept when the program dies before any answer", async () => {
  const hub = hubOf();
  const chat = await hub.open();
  model.will({ hold: true });
  await hub.say(chat, "a long and careful description of the work");
  await hub.until("the model being asked", () => model.asked.length);
  process.kill(programs()[0]!, "SIGKILL");
  await hub.until("the conversation again", () => hub.ready(chat).length === 2);
  expect(brief(await hub.shown(chat))[0]).toBe("user: a long and careful description of the work");
  await hub.close();
}, 60_000);

test.skipIf(WINDOWS)("stop gets the person out of a program that hangs, and what it was running does not run on", async () => {
  const hub = hubOf();
  const chat = await hub.open();
  model.will({ tool: { name: "bash", input: { command: "sleep 987" } } });
  await hub.say(chat, "wait for it");
  await hub.until("the command", () => hub.of(chat).some((e) => e.type === "item" && e.item.kind === "step"));
  const [pid] = programs();
  const children = await hub.until("the command's own program", () => {
    const rows = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid=,args="]).stdout.toString().split("\n").map((l) => l.trim().split(/\s+/));
    const all = [String(pid)];
    for (const one of all) all.push(...rows.filter((r) => r[1] === one).map((r) => r[0]!));
    return rows.some((r) => all.includes(r[0]!) && r.includes("987")) && all.map(Number);
  });
  process.kill(pid!, "SIGSTOP");
  expect(await hub.call("call", { chat, method: "stop" })).toBeNull();
  await hub.until("the conversation again", () => hub.ready(chat).length === 2);
  expect(brief(await hub.shown(chat)).at(-1)).toMatch(/did not answer, so it was ended/);
  const there = (child: number) => {
    try {
      return process.kill(child, 0);
    } catch {
      return false;
    }
  };
  await hub.until("the end of everything it ran", () => !children.some(there));
  await hub.say(chat, "never mind");
  await hub.until("an answer", () => hub.of(chat).some((e) => e.type === "idle"));
  await hub.close();
}, 60_000);

test.skipIf(WINDOWS)("when the hub is killed every conversation saves itself and ends", async () => {
  const hub = hubOf();
  const chat = await hub.open();
  model.will({ tool: { name: "write", input: { path: "a.txt", content: "a\n" } } }, { say: "Half an answer", hold: true });
  await hub.say(chat, "make it");
  await hub.until("the half answer", () => hub.of(chat).some((e) => e.type === "delta"));
  const [pid] = programs();
  const parent = Number(Bun.spawnSync(["ps", "-o", "ppid=", "-p", String(pid)]).stdout.toString());
  process.kill(parent, "SIGKILL");
  await hub.until("its programs ending", () => programs().length === 0);
  const dir = join(d.home, "sessions");
  const [saved] = readdirSync(dir).flatMap((sub) => readdirSync(join(dir, sub)).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(dir, sub, f), "utf8")) as { messages: { role: string; text?: string }[] }));
  expect(saved!.messages.at(-1)).toMatchObject({ role: "assistant", text: "Half an answer" });
}, 60_000);

test("what was said and done before a summary is still there when the conversation is opened again", async () => {
  const hub = hubOf();
  const chat = await hub.open();
  const notes = "Notes: the person wants a.txt and b.txt. The first is made, and the second is next.";
  model.will(
    { tool: { name: "write", input: { path: "a.txt", content: "a\n" } } },
    { fail: "This model's maximum context length is exceeded." },
    { say: notes },
    { tool: { name: "write", input: { path: "b.txt", content: "b\n" } } },
    { say: "Both are there." },
  );
  await hub.say(chat, "make a and b");
  await hub.until("the end", () => hub.of(chat).some((e) => e.type === "idle"));
  const session = hub.live()[0]!.session;
  await hub.call("close", { chat });
  const again = await hub.open(session);
  const items = brief(await hub.shown(again));
  expect(items.filter((i) => i !== "receipt")).toEqual(["user: make a and b", "write ok", expect.stringMatching(/^note: Summarised/), "write ok", "text: Both are there."]);
  // The notes are for the model. The person is not shown them as if they had written them.
  expect(items.join()).not.toContain("the second is next");
  await hub.close();
}, 60_000);

test("a folder that was moved away is not quietly made again", async () => {
  const hub = hubOf();
  const chat = await hub.open();
  model.will({ say: "Hello." });
  await hub.say(chat, "hi");
  await hub.until("the answer", () => hub.of(chat).some((e) => e.type === "idle"));
  // Windows does not let a folder be moved while a program works in it.
  if (!WINDOWS) {
    renameSync(folder, `${folder}-moved`);
    const why = await hub.say(chat, "make a.txt").then(() => "", (e: Error) => e.message);
    expect(why).toContain("is not there any more");
    expect(readdirSync(join(folder, "..")).filter((f) => join(folder, "..", f) === folder)).toEqual([]);
    mkdirSync(folder);
    model.will({ say: "Hello again." });
    await hub.say(chat, "hi again");
    await hub.until("the answer", () => hub.of(chat).filter((e) => e.type === "idle").length === 2);
  }
  await hub.close();
}, 60_000);
