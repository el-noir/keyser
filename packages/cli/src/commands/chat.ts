// The interactive session: `ah`, `ah "first message"`, `ah -c` to continue the last one here, `ah -r` to pick one.
import { ask, readLine } from "../input.ts";
import { withSession } from "../session/open.ts";
import { newSessionId, saveSession, titleOf, type SavedSession } from "../session/store.ts";

const HELP = `Type a message and press Enter. Commands:
  /help   Show this
  /exit   Leave. The session is saved, and \`ah -c\` continues it
`;

async function pick(sessions: SavedSession[]): Promise<SavedSession | undefined> {
  if (!sessions.length) return undefined;
  const shown = sessions.slice(0, 20);
  shown.forEach((s, i) => process.stderr.write(`${String(i + 1).padStart(3)}  ${s.updated.slice(0, 16).replace("T", " ")}  ${s.title}\n`));
  const answer = await ask(`Session to resume [1-${shown.length}]: `);
  return answer ? shown[Number(answer) - 1] : undefined;
}

export function chat(args: string[]): Promise<number> {
  return withSession(args, async ({ agent, model, cwd, task, resumed, sandboxNote, quiet, err, endLine, withInstructions }) => {
    const id = resumed?.id ?? newSessionId();
    let title = resumed?.title ?? "";
    err(`ah · ${model} · ${sandboxNote}\n${cwd}\n`);
    if (resumed) err(`Continuing "${resumed.title}" (${resumed.messages.filter((m) => m.role === "user").length} messages so far).\n`);
    else err("Type /help for commands.\n");

    let first = !resumed;
    const send = async (text: string): Promise<boolean> => {
      title ||= titleOf(text);
      const result = await agent.run(first ? withInstructions(text) : text);
      first = false;
      endLine();
      saveSession({ id, cwd, model, updated: new Date().toISOString(), title, messages: agent.messages });
      if (quiet && result.text) process.stdout.write(result.text.trimEnd() + "\n");
      if (result.error) process.stderr.write(`ah: ${result.status}: ${result.error}\n`);
      return result.status !== "aborted";
    };

    if (task?.trim() && !(await send(task))) return 130;
    for (;;) {
      process.stderr.write("\n› ");
      const raw = await readLine();
      if (raw === undefined) break;
      const line = raw.trim();
      if (line === "/exit" || line === "/quit") break;
      if (line === "/help") process.stderr.write(HELP);
      else if (line.startsWith("/")) process.stderr.write(`Unknown command ${line.split(" ")[0]}. Type /help.\n`);
      else if (line && !(await send(line))) break;
    }
    if (title) err("\nSaved. Continue with: ah -c\n");
    return 0;
  }, pick);
}
