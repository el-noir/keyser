// `keyser run` and `keyser -p`: one task, headless. It never asks a question and never reads stdin. This is the command the rig measures.
import { unverifiedLine, withSession } from "../session/open.ts";
import { UsageError } from "../io/usage.ts";
import { receiptText } from "../proof/receipt.ts";

export function run(args: string[]): Promise<number> {
  return withSession(args, async (session) => {
    const { agent, task, traceDir, err, endLine, withInstructions } = session;
    if (!task?.trim()) throw new UsageError("Give the task with --prompt-file or --prompt.");
    const result = await agent.run(withInstructions(task));
    endLine();
    if (result.error) process.stderr.write(`keyser: ${result.status}: ${result.error}\n`);
    if (result.unverified) process.stderr.write(`keyser: ${unverifiedLine(result.unverified)}\n`);
    // What changed and what shows it works, from the run's own trace. Saved beside it as receipt.json and receipt.md.
    const receipt = session.receipt();
    if (receipt) err(`${receiptText(receipt)}\n`);
    const s = result.summary;
    err(`[${s.stop}] ${s.turns} turns, ${s.input_tokens} in / ${s.output_tokens} out, ${s.cost_usd === null ? "cost unknown" : `$${s.cost_usd.toFixed(4)}`}, ${(s.duration_ms / 1000).toFixed(1)}s. Trace: ${traceDir}\n`);
    // The streamed reply went to stderr; stdout carries only the final reply, for scripts.
    if (result.text) process.stdout.write(result.text.trimEnd() + "\n");
    // Exit 0 whenever the agent stopped on its own. Non-zero means the harness failed.
    return result.status === "error" ? 1 : result.status === "aborted" ? 130 : 0;
  });
}
