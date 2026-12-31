// The only link between the page and the main process. The page gets no Node, no Electron and no other channel.
import { contextBridge, ipcRenderer } from "electron";
import type { Bridge } from "@shared/api.ts";

const bridge = {
  call: async (method: string, params?: unknown) => {
    const answer = (await ipcRenderer.invoke("call", method, params)) as { result: unknown } | { error: string };
    if ("error" in answer) throw new Error(answer.error);
    return answer.result;
  },
  on: (event: string, use: (value: unknown) => void) => {
    const listen = (_: unknown, name: string, value: unknown) => {
      if (name === event) use(value);
    };
    ipcRenderer.on("event", listen);
    return () => void ipcRenderer.off("event", listen);
  },
};

contextBridge.exposeInMainWorld("keyser", bridge as unknown as Bridge);
