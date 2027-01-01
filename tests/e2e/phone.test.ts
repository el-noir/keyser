// A phone on `keyser serve hub` with the real program behind it: let in from the desktop side, it sees the work that
// is going on, answers the agent's question and is shown the end of it.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HubEvent, LiveChat } from "../../packages/protocol/src/hub.ts";
import type { ChatEvent } from "../../packages/protocol/src/messages.ts";
import type { PhoneState } from "../../packages/protocol/src/phone.ts";
import { fromText } from "../../packages/phone/src/seal.ts";
import { app } from "../support/app.ts";
import { desk } from "../support/keyser.ts";
import { phone } from "../support/phone.ts";
import { task } from "../support/standin.ts";

let d: ReturnType<typeof desk>;
let folder: string;
beforeEach(() => {
  d = desk();
  folder = realpathSync.native(d.project);
  writeFileSync(join(d.home, "config.json"), JSON.stringify({ model: "lab/small", sandbox: "off", gate: "off", approvals: "ask" }));
});
afterEach(() => d.close());

test("a phone is let in, watches the work, answers the question and sees the end", async () => {
  const hub = app(d, ["hub"]);
  const events = hub.events as unknown as HubEvent[];
  const until = async <T>(what: string, look: () => T | undefined | false): Promise<T> => {
    for (let i = 0; i < 300; i++) {
      const found = look();
      if (found) return found;
      await Bun.sleep(50);
    }
    throw new Error(`Never saw ${what}. Events: ${JSON.stringify(events).slice(-1500)}`);
  };
  expect(await hub.call<PhoneState>("phone", { do: "state" })).toMatchObject({ on: false, devices: [] });
  await hub.call("phone", { do: "on" });
  const invited = await hub.call<PhoneState>("phone", { do: "invite", address: "127.0.0.1" });
  expect(invited.invite!.link).toStartWith(`http://127.0.0.1:${invited.port}/#`);
  // The page a phone loads is carried inside the program.
  const page = await (await fetch(`http://127.0.0.1:${invited.port}/`)).text();
  const script = /src="([^"]+\.js)"/.exec(page)![1]!;
  expect(await (await fetch(new URL(script, `http://127.0.0.1:${invited.port}/`))).text()).toContain("Say yes on your computer");

  const chat = await hub.call<string>("open", { folder });
  await hub.call("call", { chat, method: "send", params: { text: task("make the file", [{ name: "bash", input: { command: "echo made > made.txt" } }, "It is made."]) } });
  await until("the question", () => events.findLast((e) => e.type === "live")?.chats[0]?.ask);

  const p = await phone(invited.port, "new", fromText(new URL(invited.invite!.link).hash.slice(1), 32)!);
  const asking = await until("the phone asking", () => events.findLast((e) => e.type === "phone")?.state.asking);
  expect((p.got[0] as { wait: { number: string } }).wait.number).toBe(asking.number);
  await hub.call("phone", { do: "allow" });
  const ready = await p.until("ready", () => p.got.find((m) => "ready" in m)) as { ready: { chats: LiveChat[] } };
  expect(ready.ready.chats).toMatchObject([{ chat, folder, ask: { kind: "command", body: "echo made > made.txt" } }]);

  await p.call("attach", { chat });
  const ask = (await p.until("the question on the phone", () => p.chat().find((e) => e.type === "ask")) as Extract<ChatEvent, { type: "ask" }>).ask;
  await p.call("answer", { chat, id: ask.id, answer: { choice: "yes" } });
  await p.until("the end of the work", () => p.chat().some((e) => e.type === "idle"));
  expect(readFileSync(join(folder, "made.txt"), "utf8").trim()).toBe("made");
  // The desktop side sees the same, over its own line, so not at the same moment. It also knows a phone is connected.
  await until("the end of the work on the desktop side", () => events.some((e) => e.type === "chat" && e.event.type === "idle"));
  expect((await hub.call<PhoneState>("phone", { do: "state" })).devices).toMatchObject([{ name: "Chrome on Android", online: true }]);

  expect(await hub.close()).toBe(0);
  await p.closed();
}, 60_000);
