// Notices the address when something in a terminal starts a local server, so the browser can offer it.
import { create } from "zustand";

export const useServers = create<{ urls: string[] }>(() => ({ urls: [] }));

export function serversIn(text: string): string[] {
  const plain = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  return [...plain.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d{2,5}/g)].map((m) => m[0].replace(/0\.0\.0\.0|\[::1?\]|127\.0\.0\.1/, "localhost"));
}

/** Reads one terminal's output. Only whole lines count, because an address can arrive in pieces. */
export function serverWatch(): (data: string) => void {
  let rest = "";
  return (data) => {
    const text = rest + data;
    const end = text.lastIndexOf("\n") + 1;
    rest = text.slice(end).slice(-1000);
    const { urls } = useServers.getState();
    const fresh = serversIn(text.slice(0, end)).filter((u) => !urls.includes(u));
    if (fresh.length) useServers.setState({ urls: [...new Set([...fresh, ...urls])].slice(0, 5) });
  };
}

/** What was typed in the address bar, as a web address. */
export function address(typed: string): string {
  const text = typed.trim();
  if (!text) return "";
  if (/^https?:\/\//i.test(text)) return text;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(text)) return `http://${text}`;
  if (/^:?\d{2,5}(\/|$)/.test(text)) return `http://localhost:${text.replace(/^:/, "")}`;
  if (/^[^\s/]+\.[^\s/]{2,}/.test(text)) return `https://${text}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;
}
