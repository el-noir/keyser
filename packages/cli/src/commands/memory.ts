// `keyser memory`: the notes kept between sessions, shown and changed by the user.
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { addNote, clearNotes, forgetNotes, notesIn, notesToSend, type About, type MemoryFiles } from "@agent-harness/tools/memory.ts";
import { memoryFiles } from "../config/memory.ts";
import { loadSettings } from "../config/settings.ts";
import { UsageError } from "../io/usage.ts";

const USE = `Use:
  keyser memory                     Show what is remembered about this project and about you
  keyser memory add <note>          Remember something about this project
  keyser memory add --user <note>   Remember how you like things done, in every project
  keyser memory forget <words>      Remove the note that holds these words (--all when several do)
  keyser memory clear               Remove every note about this project (--user: about you)
  keyser memory path                Print where the two files are, to open them in an editor
The files are plain text. Editing them by hand is fine.`;

const TITLE: Record<About, string> = { project: "About this project", user: "About you, in every project" };

/** Both files as text for a person: each note, where the file is, and how many notes are too old to be sent. */
export function memoryText(files: MemoryFiles): string {
  return (["project", "user"] as const).map((about) => {
    const notes = notesIn(files[about]);
    const { left } = notesToSend(files[about]);
    return [`${TITLE[about]}  (${files[about]}${existsSync(files[about]) ? "" : ", not written yet"})`, ...(notes.length ? notes.map((n) => `  - ${n}`) : ["  nothing yet"]), ...(left ? [`  The oldest ${left} no longer fit in what is sent to the model. Remove notes you do not need.`] : [])].join("\n");
  }).join("\n\n");
}

export async function memory(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { user: { type: "boolean", default: false }, all: { type: "boolean", default: false }, cwd: { type: "string" }, help: { type: "boolean", short: "h", default: false } } });
  const cwd = values.cwd ?? process.cwd();
  const files = memoryFiles(cwd);
  const about: About = values.user ? "user" : "project";
  const [action, ...rest] = positionals;
  const out = (line: string) => process.stdout.write(line + "\n");
  if (values.help) {
    out(USE);
    return 0;
  }
  if (!action || action === "show") {
    out(memoryText(files));
    if (loadSettings(cwd).values.memory === "off") out("\nMemory is off (the memory setting), so none of this is read in or added to.");
    return 0;
  }
  if (action === "path") {
    out(`${files.project}\n${files.user}`);
    return 0;
  }
  const text = rest.join(" ").trim();
  if (action === "add") {
    if (!text) throw new UsageError(USE);
    let added;
    try {
      added = addNote(files[about], about, text);
    } catch (e) {
      throw new UsageError(e instanceof Error ? e.message : String(e));
    }
    out(added.did === "known" ? "That is already remembered." : `Remembered ${about === "user" ? "about you" : "about this project"}: ${added.note}`);
    return 0;
  }
  if (action === "forget") {
    if (!text) throw new UsageError(USE);
    // A note may be in either file; --user narrows it to yours.
    const places: About[] = values.user ? ["user"] : ["project", "user"];
    let removed = 0;
    for (const place of places) {
      const result = forgetNotes(files[place], place, text, values.all);
      if (result.matched.length > 1 && !result.removed.length) {
        out(`${result.matched.length} notes ${place === "user" ? "about you" : "about this project"} hold "${text}". Use more of the words, or --all to remove them all:\n${result.matched.map((n) => `  - ${n}`).join("\n")}`);
        return 1;
      }
      for (const note of result.removed) out(`Forgot: ${note}`);
      removed += result.removed.length;
    }
    if (!removed) out(`No note holds "${text}".`);
    return removed ? 0 : 1;
  }
  if (action === "clear") {
    const count = clearNotes(files[about], about);
    out(count ? `Removed ${count} note${count === 1 ? "" : "s"} ${about === "user" ? "about you" : "about this project"}.` : "There was nothing to remove.");
    return 0;
  }
  throw new UsageError(USE);
}
