// The phone door with stand-in conversations: who gets in, what a phone is shown, and what it may ask for.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Channel, fromText, newPair, randomKey } from "@agent-harness/phone/seal.ts";
import type { ChatEvent, ChatState } from "@agent-harness/protocol/messages.ts";
import { PHONE_LINK, type PhoneState } from "@agent-harness/protocol/phone.ts";
import { phone } from "../../../tests/support/phone.ts";
import { Hub } from "../src/serve/hub.ts";
import { addresses, PhoneDoor } from "../src/serve/phone.ts";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "keyser-phone-")));
const doors: PhoneDoor[] = [];
afterEach(() => {
  for (const door of doors.splice(0)) door.close();
});

function setup(home = mkdtempSync(join(tmpdir(), "keyser-phone-home-"))) {
  const programs: { say: (event: ChatEvent) => void; calls: [string, unknown][] }[] = [];
  const hub = new Hub((_, __, { event }) => {
    const program = { say: event, calls: [] as [string, unknown][] };
    programs.push(program);
    return { pid: 4242, call: async (method, params) => void program.calls.push([method, params]), end: async () => {}, busy: () => {}, open: () => [], kill: () => {} };
  });
  const told: PhoneState[] = [];
  const door = new PhoneDoor(hub, home, "1.2.3", (state) => told.push(state), "127.0.0.1");
  hub.phones = door;
  doors.push(door);
  const desktop = hub.connect(() => {});
  let id = 0;
  const open = async () => {
    await desktop.request({ id: ++id, method: "open", params: { folder } });
    return programs[programs.length - 1]!;
  };
  return { hub, door, told, programs, open, home };
}

const code = (state: PhoneState) => fromText(new URL(state.invite!.link).hash.slice(1), 32)!;

/** Lets a new phone in, and returns it connected. */
async function letIn(t: ReturnType<typeof setup>) {
  t.door.act({ do: "on" });
  const invited = t.door.act({ do: "invite", address: "127.0.0.1" });
  const p = await phone(invited.port, "new", code(invited));
  const wait = await p.until("the number", () => p.got.find((m) => "wait" in m)) as { wait: { number: string } };
  expect(t.door.state().asking).toEqual({ name: "Chrome on Android", number: wait.wait.number });
  t.door.act({ do: "allow" });
  const paired = await p.until("the key", () => p.got.find((m) => "paired" in m)) as { paired: { id: string; key: string } };
  await p.until("ready", () => p.got.find((m) => "ready" in m));
  return { p, ...paired.paired, port: invited.port };
}

test("is off until it is turned on, and a phone gets in only with the code and a yes", async () => {
  const t = setup();
  expect(t.door.state()).toMatchObject({ on: false, devices: [] });
  expect(() => t.door.act({ do: "invite" })).toThrow("Turn this on first");
  const { p, id, port } = await letIn(t);
  expect(p.got.find((m) => "ready" in m)).toMatchObject({ ready: { version: "1.2.3", chats: [] } });
  const state = t.door.state();
  expect(state.devices).toMatchObject([{ id, name: "Chrome on Android", online: true }]);
  // The code has done its work, and what the desktop is told never holds a key.
  expect(state.invite).toBeUndefined();
  expect(JSON.stringify(t.told)).not.toContain(JSON.parse(readFileSync(join(t.home, "phone.json"), "utf8")).devices[0].key);
  if (process.platform !== "win32") expect(statSync(join(t.home, "phone.json")).mode & 0o777).toBe(0o600);
  // The page itself is served to anyone on the network. It holds nothing.
  const page = await fetch(`http://127.0.0.1:${port}/`);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("<title>Keyser</title>");
  expect((await fetch(`http://127.0.0.1:${port}/link`)).status).toBe(404);
  expect((await fetch(`http://127.0.0.1:${port}/phone.json`)).status).toBe(404);
});

test("a code works once, a wrong one not at all, and a no sends the phone away", async () => {
  const t = setup();
  t.door.act({ do: "on" });
  const invited = t.door.act({ do: "invite", address: "127.0.0.1" });
  const wrong = await phone(invited.port, "new", randomKey());
  await wrong.closed();
  expect(wrong.clear).toEqual([{ v: PHONE_LINK, pub: expect.any(String) }, { error: "code" }]);
  expect(t.door.state().asking).toBeUndefined();

  const first = await phone(invited.port, "new", code(invited));
  await first.until("the number", () => first.got.find((m) => "wait" in m));
  const second = await phone(invited.port, "new", code(invited));
  await second.closed();
  expect(second.clear).toEqual([{ error: "code" }]);
  t.door.act({ do: "refuse" });
  await first.closed();
  expect(first.got.at(-1)).toEqual({ bye: "refused" });
  expect(t.door.state()).toMatchObject({ devices: [] });
  expect(t.door.state().asking).toBeUndefined();
  expect(() => t.door.act({ do: "allow" })).toThrow("no longer waiting");
});

test("a phone that was let in comes back with its key, until it is removed", async () => {
  const t = setup();
  const { p, id, key, port } = await letIn(t);
  p.socket.close();
  await p.closed();
  await p.until("the phone shown as away", () => !t.door.state().devices[0]!.online);

  // A new hub, as after the app was restarted, knows the phone from what was saved and listens again.
  t.door.close();
  const again = setup(t.home);
  expect(again.door.state()).toMatchObject({ on: true, port, devices: [{ id, online: false }] });
  const back = await phone(port, id, fromText(key, 32)!);
  await back.until("ready", () => back.got.find((m) => "ready" in m));
  expect(again.door.state().devices[0]!.online).toBe(true);

  const thief = await phone(port, id, randomKey());
  await thief.closed();
  expect(thief.clear.at(-1)).toEqual({ error: "removed" });

  again.door.act({ do: "remove", device: id });
  await back.closed();
  expect(back.got.at(-1)).toEqual({ bye: "removed" });
  const gone = await phone(port, id, fromText(key, 32)!);
  await gone.closed();
  expect(gone.clear).toEqual([{ error: "removed" }]);
});

test("a phone watches a conversation, speaks in it, answers and stops it, and can do nothing else", async () => {
  const t = setup();
  const program = await t.open();
  program.say({ type: "ready", state: { id: "s1", title: "build it" } as ChatState, items: [{ kind: "user", text: "build it" }] });
  program.say({ type: "working", since: 7 });
  const { p } = await letIn(t);
  const [live] = await p.call<{ chat: string; title: string }[]>("live");
  expect(live).toMatchObject({ title: "build it", since: 7 });
  const chat = live!.chat;
  // What runs on the computer, and under which number, is no business of a phone.
  expect(t.hub.live()[0]).toHaveProperty("pid", 4242);
  expect(JSON.stringify(p.got) + JSON.stringify(live)).not.toContain("4242");
  await p.call("attach", { chat });
  expect(p.chat().map((e) => e.type)).toEqual(["ready", "working"]);

  program.say({ type: "ask", ask: { id: 4, kind: "command", title: "Run this command?", body: "npm test", plain: [], why: "", canStopAsking: false, options: [] } });
  // What only the desktop app can act on stays there.
  program.say({ type: "page", do: "show" } as unknown as ChatEvent);
  await p.until("the question", () => p.chat().some((e) => e.type === "ask"));
  expect(p.chat().some((e) => (e.type as string) === "page")).toBe(false);
  await p.until("the list saying so", () => p.got.some((m) => "event" in m && m.event.type === "live" && m.event.chats[0]?.ask));

  await p.call("answer", { chat, id: 4, answer: { choice: "yes", extra: "dropped" } });
  await p.call("send", { chat, text: "and the docs" });
  await p.call("stop", { chat });
  expect(program.calls).toEqual([["answer", { id: 4, answer: { choice: "yes" } }], ["send", { text: "and the docs" }], ["stop", undefined]]);

  for (const [method, params] of [["open", { folder }], ["call", { chat, method: "setMode", params: { mode: "full-auto" } }], ["close", { chat }], ["phone", { do: "invite" }], ["setMode", { chat, mode: "full-auto" }]] as const) {
    expect(p.call(method, params)).rejects.toThrow("A phone cannot ask for");
  }
  expect(p.call("answer", { chat, id: 4, answer: { choice: "everything" } })).rejects.toThrow("not an answer");
  expect(p.call("send", { chat, text: "  " })).rejects.toThrow("nothing to send");
  await Bun.sleep(20);
  expect(program.calls).toHaveLength(3);
  expect(t.programs).toHaveLength(1);

  // Turning phones off hangs up on all of them. The conversation runs on.
  t.door.act({ do: "off" });
  await p.closed();
  expect(p.got.at(-1)).toEqual({ bye: "off" });
  // Only the desktop app is left watching.
  expect(t.hub.live()).toMatchObject([{ chat, watchers: 1 }]);
});

test("a message that is repeated or made up ends the connection", async () => {
  const t = setup();
  const { p } = await letIn(t);
  const sealed = new Channel("phone", newPair(), newPair().publicKey, randomKey()).seal({ id: 1, method: "live" });
  p.socket.send(sealed);
  await p.closed();
  expect(t.door.state().devices[0]!.online).toBe(false);
});

test("a page from somewhere else cannot open the link", async () => {
  const t = setup();
  const { port } = t.door.act({ do: "on" });
  const reply = await fetch(`http://127.0.0.1:${port}/link`, { headers: { origin: "http://evil.example", upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" } });
  expect(reply.status).toBe(403);
});

test("the address offered first is the one on the room's network", () => {
  const v4 = (address: string, internal = false) => ({ address, family: "IPv4" as const, internal, netmask: "", mac: "", cidr: null });
  expect(addresses({ lo: [v4("127.0.0.1", true)], "vEthernet (WSL)": [v4("172.28.0.1")], Tailscale: [v4("100.80.1.2")], "Wi-Fi": [v4("192.168.1.23"), { ...v4("fe80::1"), family: "IPv6" as const, scopeid: 0 }], odd: [v4("169.254.3.4")] }))
    .toEqual([{ address: "192.168.1.23", network: "Wi-Fi" }, { address: "100.80.1.2", network: "Tailscale" }, { address: "172.28.0.1", network: "vEthernet (WSL)" }]);
});
