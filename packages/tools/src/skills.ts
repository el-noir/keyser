// Skills: folders of instructions the user keeps for kinds of work, each with a SKILL.md that starts with a name
// and a one-line description. Only the names and descriptions are in the prompt; the model loads a skill's text
// when the task calls for it.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ToolError, type Tool } from "@agent-harness/core/tools/types.ts";
import { BUILTIN_SKILL_TEXT } from "./builtin-skills.ts";

export interface Skill {
  name: string;
  description: string;
  /** The skill's folder, which may hold more files the instructions refer to. Empty for a skill that comes with keyser. */
  dir: string;
  body: string;
}

/** Splits the `---` header from the text below it. Only plain `key: value` lines are read. */
export function parseSkill(text: string): { meta: Record<string, string>; body: string } {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text.trim() };
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (pair) meta[pair[1]!.toLowerCase()] = pair[2]!.trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return { meta, body: text.slice(m[0].length).trim() };
}

/** The skills that come with keyser. */
export function builtinSkills(): Skill[] {
  return Object.entries(BUILTIN_SKILL_TEXT).map(([folder, text]) => {
    const { meta, body } = parseSkill(text);
    return { name: meta.name || folder, description: meta.description ?? "", dir: "", body };
  });
}

/** Reads every skill under `dirs`, on top of the ones that come with keyser. A later folder wins when two skills share a name. */
export function loadSkills(dirs: string[], builtin: Skill[] = builtinSkills()): Skill[] {
  const byName = new Map<string, Skill>(builtin.map((s) => [s.name, s]));
  for (const root of dirs) {
    if (!existsSync(root)) continue;
    let entries: string[];
    try {
      entries = readdirSync(root).sort();
    } catch {
      continue;
    }
    for (const entry of entries) {
      const dir = join(root, entry);
      const file = join(dir, "SKILL.md");
      try {
        if (!statSync(file).isFile()) continue;
        const { meta, body } = parseSkill(readFileSync(file, "utf8"));
        const name = (meta.name || entry).toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
        if (!body) continue;
        byName.set(name, { name, description: meta.description || body.split("\n")[0]!.replace(/^#+\s*/, ""), dir, body });
      } catch {
        // No SKILL.md here, or it cannot be read: not a skill.
      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const LIST_CAP = 2000;
const BODY_CAP = 30_000;

export function skillTool(skills: Skill[]): Tool {
  const lines: string[] = [];
  let used = 0;
  let left = 0;
  for (const skill of skills) {
    const line = `- ${skill.name}: ${skill.description.slice(0, 160)}`;
    if (used + line.length > LIST_CAP) left++;
    else {
      lines.push(line);
      used += line.length;
    }
  }
  return {
    readOnly: true,
    spec: {
      name: "skill",
      description: `Load the instructions for a kind of work before you start it. Use one whenever the task matches its description.\n${lines.join("\n")}${left ? `\n(${left} more not shown)` : ""}`,
      schema: {
        type: "object",
        properties: { name: { type: "string", description: "The skill's name from the list" } },
        required: ["name"],
        additionalProperties: false,
      },
    },
    async run(input) {
      const wanted = String(input.name ?? "").trim().toLowerCase();
      const skill = skills.find((s) => s.name === wanted);
      if (!skill) throw new ToolError(`There is no skill "${wanted}". Skills: ${skills.map((s) => s.name).join(", ")}.`);
      let others: string[] = [];
      try {
        if (skill.dir) others = readdirSync(skill.dir).filter((f) => f !== "SKILL.md").slice(0, 30);
      } catch {
        // The folder went away; the text is still good.
      }
      const body = skill.body.length > BODY_CAP ? `${skill.body.slice(0, BODY_CAP)}\n[... cut${skill.dir ? `. Read the rest in ${join(skill.dir, "SKILL.md")}` : ""} ...]` : skill.body;
      return `Skill "${skill.name}", ${skill.dir ? `from ${skill.dir}` : "which comes with keyser"}${others.length ? `\nOther files in that folder, to read when the instructions mention them: ${others.join(", ")}` : ""}\n\n${body}`;
    },
  };
}
