// A web page beside the chat, in a process of its own that cannot reach the app.
import { ArrowClockwise, ArrowLeft, ArrowRight, ArrowSquareOut, GlobeSimple, WifiSlash, X } from "@phosphor-icons/react";
import type { WebviewTag } from "electron";
import { useEffect, useRef, useState } from "react";
import { usePanes } from "@/state/panes.ts";
import { address, useServers } from "./servers.ts";
import "./browser.css";

export function BrowserPane({ id, url }: { id: string; url: string }) {
  const ref = useRef<WebviewTag>(null);
  const [first, setFirst] = useState(url);
  const [typed, setTyped] = useState(url);
  const [failed, setFailed] = useState("");
  const [now, setNow] = useState({ loading: false, back: false, forward: false });
  const { urls } = useServers();

  useEffect(() => {
    const web = ref.current;
    if (!web) return;
    const look = () => setNow({ loading: web.isLoading(), back: web.canGoBack(), forward: web.canGoForward() });
    const moved = (e: Event & { url?: string; isMainFrame?: boolean }) => {
      if (e.isMainFrame === false || !e.url) return;
      setTyped(e.url);
      usePanes.getState().update(id, { kind: "browser", url: e.url });
      look();
    };
    const on: [string, (e: never) => void][] = [
      ["did-start-loading", () => {
        setFailed("");
        setNow((n) => ({ ...n, loading: true }));
      }],
      ["did-stop-loading", look],
      ["did-navigate", moved],
      ["did-navigate-in-page", moved],
      ["page-title-updated", (e: { title: string }) => usePanes.getState().update(id, { kind: "browser", url: web.getURL() }, e.title.slice(0, 60))],
      // -3 is a page that was left before it finished, which is not a failure.
      ["did-fail-load", (e: { errorCode: number; isMainFrame: boolean; validatedURL: string }) => {
        if (e.isMainFrame && e.errorCode !== -3) setFailed(e.errorCode === -102 ? `Nothing answers at ${e.validatedURL}. Is the server running?` : `${e.validatedURL} could not be opened.`);
      }],
    ];
    for (const [name, act] of on) web.addEventListener(name as "dom-ready", act as () => void);
    return () => {
      for (const [name, act] of on) web.removeEventListener(name as "dom-ready", act as () => void);
    };
  }, [first !== ""]);

  const go = (text: string) => {
    const next = address(text);
    if (!next) return;
    setTyped(next);
    if (ref.current) void ref.current.loadURL(next).catch(() => {});
    else {
      setFirst(next);
      usePanes.getState().update(id, { kind: "browser", url: next });
    }
  };
  return (
    <div className="pane">
      <form className="address-row" onSubmit={(e) => {
        e.preventDefault();
        go(typed);
      }}>
        <button type="button" className="icon-button" aria-label="Back" data-tip="Back" disabled={!now.back} onClick={() => ref.current?.goBack()}><ArrowLeft size={14} /></button>
        <button type="button" className="icon-button" aria-label="Forward" data-tip="Forward" disabled={!now.forward} onClick={() => ref.current?.goForward()}><ArrowRight size={14} /></button>
        <button type="button" className="icon-button" aria-label={now.loading ? "Stop loading" : "Load again"} data-tip={now.loading ? "Stop loading" : "Load again"} disabled={!first} onClick={() => (now.loading ? ref.current?.stop() : ref.current?.reload())}>{now.loading ? <X size={14} /> : <ArrowClockwise size={14} />}</button>
        <input aria-label="Address" placeholder="Type an address, like localhost:3000" spellCheck={false} autoFocus={!url} value={typed} onChange={(e) => setTyped(e.target.value)} onFocus={(e) => e.target.select()} />
        <button type="button" className="icon-button" aria-label="Open in your own browser" data-tip="Open in your own browser" disabled={!first} onClick={() => void window.keyser.call("openLink", { url: typed })}><ArrowSquareOut size={14} /></button>
      </form>
      {now.loading && <div className="loading" />}
      {failed && <div className="pane-empty"><WifiSlash size={30} weight="light" /><h3>This page did not open</h3><p>{failed}</p><button className="button" onClick={() => go(typed)}>Try again</button></div>}
      {first ? <webview ref={ref as never} className="web-page" src={first} partition="persist:browser" style={failed ? { display: "none" } : { display: "flex" }} /> : (
        <div className="pane-empty">
          <GlobeSimple size={30} weight="light" />
          <h3>{urls.length ? "Running on this computer" : "See your project running"}</h3>
          <p>{urls.length ? "Pick one to open it here, beside the chat." : "Start it in a terminal and its address shows up here. Or type an address above."}</p>
          <div className="servers">{urls.map((u) => <button key={u} className="button mono" onClick={() => go(u)}>{u.replace("http://", "")}</button>)}</div>
        </div>
      )}
    </div>
  );
}
