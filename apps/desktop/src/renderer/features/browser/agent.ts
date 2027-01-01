// Which page in the Browser panel belongs to which chat's agent, and whether the person has taken it over.
import { create } from "zustand";
import { useChats } from "@/state/chats.ts";
import { tabsOf, usePanes } from "@/state/panes.ts";

interface AgentPages {
  /** The chat whose agent works in a pane, by the pane's id. Chats are named as the main process names them. */
  owner: Record<string, string>;
  /** Chats whose page the person is using themselves. The agent's next action there waits. */
  held: Record<string, boolean>;
}

export const useAgentPages = create<AgentPages>(() => ({ owner: {}, held: {} }));

const paneOf = (chat: string) => Object.entries(useAgentPages.getState().owner).find(([, c]) => c === chat)?.[0];

/** Tells the agent to wait, or to go on. */
export function hold(chat: string, held: boolean) {
  useAgentPages.setState((s) => ({ held: { ...s.held, [chat]: held } }));
  void window.keyser.call("chatCall", { chat, method: "pageHold", params: { held } }).catch(() => {});
}

/**
 * The agent of a chat wants its page: the one it has is brought forward, or one is opened for it. A page left from
 * an earlier chat is used again before another is opened. With `show` false the page it had is gone.
 */
export function agentPage(chat: string, show: boolean) {
  const panes = usePanes.getState();
  const open = tabsOf(panes.layout).filter((t) => t.data.kind === "browser" && t.data.agent);
  const { owner, held } = useAgentPages.getState();
  if (!show) {
    if (held[chat]) hold(chat, false);
    return useAgentPages.setState({ owner: Object.fromEntries(Object.entries(owner).filter(([, c]) => c !== chat)) });
  }
  const mine = paneOf(chat);
  if (mine && open.some((t) => t.id === mine)) return panes.select(mine);
  const live = new Set(Object.values(useChats.getState().chats).map((c) => c.engine));
  const spare = open.find((t) => !owner[t.id] || !live.has(owner[t.id]!));
  const id = spare?.id ?? panes.openBrowser("", true);
  if (spare) panes.select(spare.id);
  useAgentPages.setState({ owner: { ...Object.fromEntries(Object.entries(owner).filter(([pane, c]) => c !== chat && pane !== id)), [id]: chat } });
}
