// Going back: undo the last step, redo it, or return to an earlier message with the files and the conversation
// as they were then. Built on the folder snapshots, so it covers what commands changed as well as file edits.
import type { Agent } from "@agent-harness/core/loop/agent.ts";
import type { Change, Snapshot, SnapshotStore } from "@agent-harness/tools/snapshots.ts";

export interface WentBack {
  /** What the folder was returned to, in words. */
  title: string;
  /** One line per file put back, removed or recreated. */
  lines: string[];
}

export interface RewindPoint {
  id: number;
  label: string;
  time: string;
  /** False when only the files can go back, because the conversation before it was summarised. */
  conversation: boolean;
}

const VERB: Record<Change["status"], string> = { new: "recreated", changed: "restored", removed: "removed" };

export const changeLines = (changes: Change[], max = 12) => [...changes.slice(0, max).map((c) => `${VERB[c.status]} ${c.path}`), ...(changes.length > max ? [`… and ${changes.length - max} more`] : [])];

type Steerable = Pick<Agent, "steer">;

const tell = (agent: Steerable, what: string, changes: Change[]) => {
  if (changes.length) agent.steer(`The user ${what}. These files changed on disk as a result:\n${changes.slice(0, 40).map((c) => `${c.path} (${VERB[c.status]})`).join("\n")}\nRead them again before editing.`, true);
};

/** Puts the folder back to how it was before the agent's most recent step that changed anything. */
export function undoStep(store: SnapshotStore, agent: Steerable): WentBack | undefined {
  // A step that turned out to change nothing is skipped, so one undo always undoes something.
  for (;;) {
    const point = store.latest("tools");
    if (!point) return undefined;
    if (!store.changes(point).length) {
      store.drop(point.id);
      continue;
    }
    const { changes } = store.restore(point);
    tell(agent, `undid your step "${point.label}"`, changes);
    return { title: point.label, lines: changeLines(changes) };
  }
}

/** Reverses the last undo or rewind. */
export function redoStep(store: SnapshotStore, agent: Steerable): WentBack | undefined {
  const point = store.latest("undo");
  if (!point) return undefined;
  const { changes, before } = store.restore(point);
  // The state just left is not a second redo: one redo, then the history starts again.
  store.drop(before.id);
  store.drop(point.id);
  tell(agent, "brought back the changes that were undone", changes);
  return { title: "what the last undo took away", lines: changeLines(changes) };
}

export const rewindPoints = (store: SnapshotStore): RewindPoint[] =>
  store.list().filter((p): p is Snapshot => p.kind === "run").map((p) => ({ id: p.id, label: p.label, time: p.time, conversation: p.messages !== undefined })).reverse();

/**
 * Returns the folder, and where possible the conversation, to the moment a message was sent. `conversation` is
 * false when the earlier conversation no longer exists to go back to; the files still go back.
 */
export function rewindTo(store: SnapshotStore, agent: Pick<Agent, "steer" | "messages"> & { rewindTo?: Agent["rewindTo"] }, id: number): WentBack & { conversation: boolean; empty: boolean } {
  const point = store.list().find((p) => p.id === id && p.kind === "run");
  if (!point) throw new Error("That point is no longer recorded.");
  const { changes } = store.restore(point);
  const conversation = point.messages !== undefined && Boolean(agent.rewindTo?.(point.messages));
  if (!conversation) tell(agent, `took the folder back to how it was when they wrote "${point.label}"`, changes);
  return { title: point.label, lines: changeLines(changes), conversation, empty: agent.messages.length === 0 };
}
