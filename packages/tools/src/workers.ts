// workers: hand pieces of real work to agents that can edit and run commands. Each one works in its own copy of
// the project, so they can run side by side without touching each other's files or the real ones. When one finishes,
// what it changed is brought into the real project; a file that changed in two places is merged when the changes do
// not overlap, and otherwise left as it is and reported.
import { ToolError, type Tool } from "@agent-harness/core/tools/types.ts";

export interface WorkerJob {
  description: string;
  prompt: string;
}

export interface WorkerReport {
  description: string;
  /** "done", or why it stopped early. */
  status: string;
  /** The worker's final reply. */
  text: string;
  error?: string;
  /** Files brought into the project as the worker left them. */
  applied: string[];
  /** Files that had also changed in the project, and were combined line by line. */
  merged: string[];
  /** Files that changed in both places in the same lines. The project's file is untouched; `kept` is the worker's version. */
  clashes: { path: string; kept: string }[];
  /** Paths left alone because they are, or go through, a link to somewhere else. */
  links?: string[];
  /** Where the worker's whole copy is, when its work was not brought in. */
  copy?: string;
  /** Steps it could not take because the user's permission setting asks before them. */
  refused: number;
}

/** Runs the jobs side by side and brings their work into the project. */
export type WorkerRunner = (jobs: WorkerJob[], signal?: AbortSignal) => Promise<WorkerReport[]>;

export const MAX_WORKERS = 4;

export const WORKER_BRIEF = "You are a worker for another agent, not talking to the user. You have your own copy of the project: edit files and run commands in it freely. Other workers are changing other parts at the same time, so change only what your task needs and do not reformat or reorganise anything else. Check your work the way the project checks it. When you finish, reply once: what you changed and why, what you ran and what it showed, and anything left undone.\n\nTask:\n";

function reportText(r: WorkerReport, n: number): string {
  const out = [`## Worker ${n}: ${r.description}`];
  const why = r.error ?? r.status.replaceAll("_", " ");
  if (r.status !== "done") out.push(`It stopped early (${why}), so NONE of its changes were brought into the project.${r.copy ? ` Its copy is kept at ${r.copy}.` : ""}`);
  else if (!r.applied.length && !r.merged.length && !r.clashes.length) out.push("It finished and changed no files.");
  else {
    if (r.applied.length) out.push(`Brought into the project: ${r.applied.join(", ")}`);
    if (r.merged.length) out.push(`Combined with changes already in the project (read these again before relying on them): ${r.merged.join(", ")}`);
    if (r.links?.length) out.push(`NOT brought in, because the path is a link or goes through one: ${r.links.join(", ")}. Make that change yourself if it is wanted.`);
    for (const c of r.clashes) out.push(`CLASH in ${c.path}: it changed here too, in the same lines. The project's file was left as it is. The worker's version is at ${c.kept}; read both and merge them yourself.`);
  }
  if (r.refused) out.push(`${r.refused} of its steps were refused, because the user's permission setting asks before them and a worker cannot ask.`);
  if (r.text.trim()) out.push(`Its report${r.status === "done" ? "" : " (unfinished)"}:\n${r.text.trim()}`);
  return out.join("\n");
}

/** Splits the tool's one text argument into jobs: a line of dashes between them, the first line of each its name. */
export function parseJobs(text: unknown): WorkerJob[] {
  return String(text ?? "").replace(/\r\n/g, "\n").split(/^\s*-{3,}\s*$/m).map((part) => part.trim()).filter(Boolean).map((part) => {
    const [first = "", ...rest] = part.split("\n");
    return { description: first.replace(/^#+\s*/, "").trim().slice(0, 80), prompt: rest.join("\n").trim() };
  });
}

export function workersTool(run: WorkerRunner): Tool {
  return {
    // It changes the project's files when the work comes back.
    readOnly: false,
    spec: {
      name: "workers",
      description:
        `Hand up to ${MAX_WORKERS} independent pieces of work to worker agents that run side by side. Each has its own copy of the project, its own empty context, and can edit files and run commands. When they finish, their changes are brought into the project and you get each one's report. Use it for work that splits into parts touching different files, such as the same change in several modules, or a feature and its tests in separate places. Do the work yourself when it is small, when the parts depend on each other's results, or when they would edit the same lines. Afterwards the project holds all their changes: run the project's check yourself, and resolve any clash that is reported.`,
      schema: {
        type: "object",
        properties: {
          jobs: { type: "string", description: `One to ${MAX_WORKERS} jobs, with a line holding only --- between them. The first line of a job is three to six words naming it, shown to the user. The rest is everything the worker needs: what to change, in which files, how to check it, and what to leave alone. It sees nothing of this conversation` },
        },
        required: ["jobs"],
        additionalProperties: false,
      },
    },
    async run(input, ctx) {
      const jobs = parseJobs(input.jobs);
      if (!jobs.length) throw new ToolError("Give at least one job.");
      if (jobs.length > MAX_WORKERS) throw new ToolError(`At most ${MAX_WORKERS} workers at once. Send the rest in a second call.`);
      const thin = jobs.findIndex((j) => j.prompt.length < 40);
      if (thin >= 0) throw new ToolError(`The prompt of job ${thin + 1} is too short for a worker that knows nothing of this conversation. Say what to change, where, and how to check it.`);
      const reports = await run(jobs.map((j) => ({ description: j.description || "work", prompt: WORKER_BRIEF + j.prompt })), ctx.signal);
      if (ctx.signal?.aborted) throw new ToolError("The workers were interrupted. Nothing more was brought into the project.");
      return reports.map((r, i) => reportText(r, i + 1)).join("\n\n");
    },
  };
}
