// What was open in each project: the chats, the panes beside them and the words not sent yet. The window says what it
// is whenever it changes. It is kept here and not by the window itself, because a page's own storage reaches the disk
// some time later, and a computer that goes off does not wait for that.
import { join } from "node:path";
import { app } from "electron";
import { readKept, writeKept } from "./keep.ts";
import { log } from "./log.ts";

/** Most projects that are remembered, the ones used longest ago going first. */
const MAX = 40;

const file = () => join(app.getPath("userData"), "layouts.json");
let all: Record<string, unknown> | undefined;
const load = () => (all ??= (readKept(file()) as Record<string, unknown> | undefined) ?? {});

export const layoutOf = (root: string): unknown => load()[root] ?? null;

export function saveLayout(root: string, layout: unknown) {
  const { [root]: before, ...others } = load();
  if (JSON.stringify(before) === JSON.stringify(layout)) return;
  all = Object.fromEntries([...Object.entries(others), [root, layout]].slice(-MAX) as [string, unknown][]);
  try {
    writeKept(file(), JSON.stringify(all));
  } catch (e) {
    log("what is open could not be saved", e);
  }
}
