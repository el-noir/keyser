// `keyser run` and `keyser -p`: one task, headless. It never asks a question and never reads stdin. This is the command the rig measures.
import { unverifiedLine, withSession } from "../session/open.ts";
import { UsageError } from "../io/usage.ts";
import { show } from "../io/show.ts";
import { cutShort } from "../io/leaving.ts";
import { Saver } from "../session/keep.ts";
import { receiptText } from "../proof/receipt.ts";
import { isAllowed, isLocalSite, needsApproval, siteAllowed, siteOf } from "@agent-harness/tui/session/approvals.ts";
import { loadAllowed, loadAllowedSites } from "../config/allowed.ts";

const NOBODY = "Nobody is here to answer: the user's permission setting asks before this step, and this run is unattended. Do the task another way if there is one. If there is not, leave this step out and say so in your final reply.";

/** `memory` is for `keyser -p`, a person's own one-off. `keyser run` itself is measured, so each run there stands alone. */
export function run(args: string[], opts: { memory?: boolean } = {}): Promise<number> {
  // --unattended: for work nobody is watching, such as `keyser overnight`. A step that a session would stop and ask
  // about under the user's permission setting is refused, with the reason given to the agent, instead of taken.
  const unattended = args.includes("--unattended");
  // --no-save: for work in a copy of the folder that is thrown away, where nobody could carry on with it.
  const save = !args.includes("--no-save");
  return withSession(args.filter((a) => a !== "--unattended" && a !== "--no-save"), async (session) => {
    const { agent, task, traceDir, err, endLine, withInstructions } = session;
    if (unattended) {
      session.ui.approve = async (call) => {
        const mode = session.approvals;
        if (call.name === "web_fetch" || (call.name === "browser" && call.input.action === "open")) {
          const site = siteOf(call.input.url);
          return !site || mode === "full-auto" || isLocalSite(site) || siteAllowed(site, loadAllowedSites()) ? true : NOBODY;
        }
        if (call.name === "browser") return true;
        if (!needsApproval(mode, call.name, session.commandsSandboxed, session.webSeen)) return true;
        if (call.name === "bash" && isAllowed(String(call.input.command ?? ""), loadAllowed())) return true;
        return NOBODY;
      };
    }
    if (!task?.trim()) throw new UsageError("Give the task with --prompt-file or --prompt.");
    // Saved like any other conversation, so that one that was cut off, or that left something open, can be carried on with.
    const saver = save ? new Saver(session) : undefined;
    const work = agent.run(session.resumed ? task : withInstructions(task));
    if (saver) {
      saver.task = task;
      saver.save(true);
    }
    const result = await work;
    endLine();
    saver?.save(cutShort());
    if (result.error) show(process.stderr, `keyser: ${result.status}: ${result.error}\n`);
    if (result.unverified) process.stderr.write(`keyser: ${unverifiedLine(result.unverified)}\n`);
    // What changed and what shows it works, from the run's own trace. Saved beside it as receipt.json and receipt.md.
    const receipt = session.receipt();
    if (receipt) err(`${receiptText(receipt, session.words === "plain")}\n`);
    if (session.private) err(`${session.private.summary()}\n`);
    const s = result.summary;
    err(`[${s.stop}] ${s.turns} turns, ${s.input_tokens} in / ${s.output_tokens} out, ${s.cost_usd === null ? "cost unknown" : `$${s.cost_usd.toFixed(4)}`}, ${(s.duration_ms / 1000).toFixed(1)}s. Trace: ${traceDir}\n`);
    if (saver && !saver.unsaved && result.status !== "done") err("To carry on with it: keyser -c\n");
    // The streamed reply went to stderr; stdout carries only the final reply, for scripts.
    if (result.text) show(process.stdout, result.text.trimEnd() + "\n");
    // Exit 0 whenever the agent stopped on its own. Non-zero means the harness failed.
    return result.status === "error" ? 1 : result.status === "aborted" ? 130 : 0;
  }, undefined, opts.memory ? { memory: true } : {});
}
