// `ah chat`: a small interactive session, one line per message.
import { withSession } from "../session.ts";

export function chat(args: string[]): Promise<number> {
  return withSession(args, async ({ agent, quiet, endLine, withInstructions }) => {
    // Lines are read straight from stdin, so piped input works the same as a terminal.
    const lines = (async function* () {
      let buffer = "";
      for await (const chunk of process.stdin) {
        buffer += String(chunk);
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          yield buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
        }
      }
      if (buffer) yield buffer;
    })();
    let first = true;
    process.stderr.write("\n› ");
    for await (const raw of lines) {
      const line = raw.trim();
      if (line === "/exit" || line === "/quit") break;
      if (line) {
        const result = await agent.run(first ? withInstructions(line) : line);
        first = false;
        endLine();
        if (quiet && result.text) process.stdout.write(result.text.trimEnd() + "\n");
        if (result.error) process.stderr.write(`ah: ${result.status}: ${result.error}\n`);
        if (result.status === "aborted") break;
      }
      process.stderr.write("\n› ");
    }
    return 0;
  });
}
