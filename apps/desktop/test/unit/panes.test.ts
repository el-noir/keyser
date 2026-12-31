import { expect, test } from "bun:test";
import { placeFor, type Pane } from "../../src/renderer/state/panes.ts";

const set = (id: string, ...kinds: Pane["kind"][]) => ({ type: "tabset" as const, id, tabs: kinds.map((kind, i) => ({ id: `${id}${i}`, data: { kind } as Pane })) });
const [wide, narrow] = [() => true, () => false];

test("a new pane joins its own kind, preferring the one in use", () => {
  expect(placeFor("file", [set("a", "file"), set("b", "browser"), set("c", "file")], "c", wide)).toEqual({ tabsetId: "c" });
  expect(placeFor("terminal", [set("a", "file"), set("t", "terminal")], "a", wide)).toEqual({ tabsetId: "t" });
});

test("terminals go along the bottom, and other things beside or above them", () => {
  expect(placeFor("terminal", [set("a", "file")], "a", wide)).toMatchObject({ target: { tabsetId: "a", region: "bottom" } });
  expect(placeFor("browser", [set("a", "file"), set("t", "terminal")], "t", wide)).toMatchObject({ target: { tabsetId: "a", region: "right" } });
  expect(placeFor("browser", [set("a", "file")], "a", narrow)).toEqual({ tabsetId: "a" });
  expect(placeFor("file", [set("t", "terminal")], "t", wide)).toMatchObject({ target: { tabsetId: "t", region: "top" } });
});
