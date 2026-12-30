// Runs inside the command sandbox, where there is no network at all. It listens on a local port and passes every
// connection to the scope proxy's socket outside, which is the only way out.
import { connect, createServer } from "node:net";

export function runBridge(socketPath: string, port: number): void {
  createServer((client) => {
    const out = connect(socketPath);
    const drop = () => { client.destroy(); out.destroy(); };
    client.on("error", drop);
    out.on("error", drop);
    client.pipe(out);
    out.pipe(client);
  }).listen(port, "127.0.0.1");
}

/** The word that asks the program to run as the bridge. The command line understands it and nothing else uses it. */
export const BRIDGE_WORD = "__scope-bridge";

/**
 * How to start the bridge: this same program again, asked to be the bridge. The built program carries no source
 * files to point at, so it is never started from a file of its own on disk.
 */
export function bridgeCommand(socketPath: string, port: number): string[] {
  return [...selfCommand(), BRIDGE_WORD, socketPath, String(port)];
}

/** The words that start this same program again: the built program by itself, or the runtime with the source file it was started from. */
export function selfCommand(): string[] {
  const built = /^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(Bun.main);
  return [process.execPath, ...(built ? [] : [Bun.main])];
}

if (import.meta.main) runBridge(process.argv[2]!, Number(process.argv[3]));
