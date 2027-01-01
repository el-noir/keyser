// What the window remembers and what it lets go of, without a window: the page's state on a stand-in for the app.
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import type { ChatEvent, ChatState } from "../../../../packages/protocol/src/messages.ts";

const g = globalThis as unknown as Record<string, unknown>;
const added = ["localStorage", "window", "document", "matchMedia", "keyser", "addEventListener"].map((name) => [name, g[name]] as const);
afterAll(async () => {
  // What is still to be written down is written before the stand-in goes.
  useApp.setState({ project: null });
  await wait(600);
  for (const [name, was] of added) was === undefined ? delete g[name] : (g[name] = was);
});

/** What the app was told to keep for each project. */
const disk: Record<string, { edits: Record<string, unknown>; chats: unknown[] }> = {};
/** When set, a chat that is opened waits for it. */
let opening: Promise<unknown> | undefined;
Object.assign(g, {
  window: g,
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  document: { documentElement: { dataset: {}, style: { setProperty() {} } }, querySelector: () => null, addEventListener() {} },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  addEventListener() {},
  keyser: {
    on: () => () => {},
    call: async (method: string, params: { root: string; layout: (typeof disk)[string] }) => {
      if (method === "saveLayout") disk[params.root] = structuredClone(params.layout);
      if (method === "chatOpen") return (await opening, "c-1");
      if (method === "openFolder") return { root: params.root, name: "b" };
      if (method === "layout") return { saved: null, running: [] };
      if (method === "account" || method === "list") return [];
      if (method === "write") return 2000;
      if (method === "gitState") return { repo: false, branch: "", files: [] };
      return null;
    },
  },
});
mock.module("../../src/renderer/lib/monaco.ts", () => ({
  monaco: {
    Uri: { from: (x: unknown) => x },
    editor: {
      createModel(text: string) {
        let version = 1;
        const told: (() => void)[] = [];
        return {
          getValue: () => text, getAlternativeVersionId: () => version, getFullModelRange: () => null, dispose() {},
          onDidChangeContent: (fn: () => void) => told.push(fn),
          pushEditOperations: (_: unknown, [edit]: [{ text: string }]) => ((text = edit.text), version++, told.forEach((fn) => fn())),
        };
      },
    },
  },
  languageOf: () => "text",
}));

const { send, useChats } = await import("../../src/renderer/state/chats.ts");
const { openFolder, useApp } = await import("../../src/renderer/state/app.ts");
const { restore, watchLayout } = await import("../../src/renderer/state/layout.ts");
const files = await import("../../src/renderer/features/editor/models.ts");
watchLayout();

const wait = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
const ready = (...items: unknown[]) => ({ type: "ready", state: { id: "s1", title: "t" } as ChatState, items }) as ChatEvent;
const chat = () => Object.values(useChats.getState().chats)[0]!;
const open = (chats: unknown[]) => restore("/a", { chats, active: 0, panes: null, edits: {} }, []);
beforeEach(() => {
  opening = undefined;
  useChats.getState().reset();
  useApp.setState({ project: { root: "/a", name: "a" } as never, cutOff: [], confirm: null });
});

test("a chat that is joined in the middle of work shows that work, whatever arrives before its name is known", async () => {
  let named = () => {};
  opening = new Promise<void>((resolve) => (named = resolve));
  open([{ session: "s1", title: "t" }]);
  const { receive } = useChats.getState();
  for (const event of [ready({ kind: "user", text: "do it" }), { type: "working", since: 5 }, { type: "ask", ask: { id: 1, kind: "command", title: "Run", body: "ls", plain: [] } }] as ChatEvent[]) receive("c-1", event);
  named();
  await wait();
  expect(chat().talk).toMatchObject({ since: 5, asks: [{ id: 1 }] });
  expect(useApp.getState().cutOff).toEqual([]);
});

test("sending something else leaves the words in the message box alone", async () => {
  open([{ session: "s1", title: "t", draft: "not sent yet" }]);
  await wait();
  useChats.getState().receive("c-1", ready({ kind: "user", text: "hi" }));
  await wait();
  await send(chat(), "Carry on from where you stopped.");
  expect(chat().draft).toBe("not sent yet");
  useChats.getState().draft(chat().key, "now this ");
  await send(chat(), "now this");
  expect(chat().draft).toBe("");
});

test("words typed after a message that waits for its chat to open are still there when it has opened", async () => {
  open([{ session: "s1", title: "t" }]);
  await wait();
  await send(chat(), "first");
  useChats.getState().draft(chat().key, "second, still typing");
  useChats.getState().receive("c-1", ready());
  await wait();
  expect(chat()).toMatchObject({ draft: "second, still typing" });
  expect(chat().early).toBeUndefined();
});

test("an edit is kept until it is saved or let go, and never turns up in another project", async () => {
  open([{ session: "s1", title: "t" }]);
  const type = async (text: string) => (await files.openText("x.ts", "old\n", 1)).model.pushEditOperations([], [{ text }] as never, () => null);
  await type("mine\n");
  await wait(600);
  expect(disk["/a"]!.edits).toEqual({ "x.ts": { text: "mine\n", stamp: 1 } });
  await files.saveFile("x.ts");
  await wait(600);
  expect(disk["/a"]!.edits).toEqual({});

  await type("thrown away\n");
  await wait(600);
  openFolder("/b");
  await useApp.getState().confirm!.buttons[0]!.act!();
  await wait(600);
  expect(disk["/a"]!.edits).toEqual({});
  expect(disk["/b"]!.edits).toEqual({});
});

test("text from before a crash goes along when its file is renamed, and one that is too long does not cost the others", async () => {
  files.bringBack({ "a.ts": { text: "typed before the crash", stamp: 1 } });
  files.carryText("a.ts", "b.ts");
  expect((await files.openText("b.ts", "on disk", 2)).model.getValue()).toBe("typed before the crash");
  files.bringBack({ "big.sql": { text: "x".repeat(1_000_001) }, "small.ts": { text: "small" } });
  expect(Object.keys(files.unsavedText(false))).toEqual(["small.ts"]);
});
