// The only link between the page and the main process. The page gets no Node, no Electron and no other channel.
import { contextBridge, ipcRenderer } from "electron";
import type { Bridge } from "@shared/api.ts";

/** What the page does on each event. The main process is listened to once, however many parts of the page want to know. */
const uses = new Map<string, Set<(value: unknown) => void>>();
ipcRenderer.on("event", (_, name: string, value: unknown) => {
  for (const use of [...(uses.get(name) ?? [])]) use(value);
});

const bridge = {
  call: async (method: string, params?: unknown) => {
    const answer = (await ipcRenderer.invoke("call", method, params)) as { result: unknown } | { error: string };
    if ("error" in answer) throw new Error(answer.error);
    return answer.result;
  },
  on: (event: string, use: (value: unknown) => void) => {
    const all = uses.get(event) ?? new Set();
    uses.set(event, all.add(use));
    return () => void all.delete(use);
  },
};

contextBridge.exposeInMainWorld("keyser", bridge as unknown as Bridge);
