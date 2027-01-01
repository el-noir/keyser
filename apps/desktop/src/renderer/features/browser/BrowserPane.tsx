// A web page beside the chat, in a process of its own that cannot reach the app. The agent of a chat can be given
// one to work in: the person watches what it does there, can use the page too, and can take it over.
import { ArrowClockwise, ArrowLeft, ArrowRight, ArrowSquareOut, CursorClick, GlobeSimple, HandPalm, WifiSlash, X } from "@phosphor-icons/react";
import type { WebviewTag } from "electron";
import { useEffect, useRef, useState } from "react";
import { useChats } from "@/state/chats.ts";
import { usePanes } from "@/state/panes.ts";
import { hold, useAgentPages } from "./agent.ts";
import { address, useServers } from "./servers.ts";
import "./browser.css";

/** A page with nothing on it yet has no address worth showing. */
const shownAs = (url: string) => (url === "about:blank" ? "" : url);

export function BrowserPane({ id, url, agent = false }: { id: string; url: string; agent?: boolean }) {
  const ref = useRef<WebviewTag>(null);
  // The agent's page is there from the start, so it has something to open its first address in.
  const [first, setFirst] = useState(url || (agent ? "about:blank" : ""));
  const [typed, setTyped] = useState(shownAs(url));
  const [ready, setReady] = useState(false);
  const chat = useAgentPages((s) => s.owner[id]);
  const pane = (next: string) => ({ kind: "browser" as const, url: next, ...(agent ? { agent } : {}) });
  const [failed, setFailed] = useState("");
  const [now, setNow] = useState({ loading: false, back: false, forward: false });
  const { urls } = useServers();

  useEffect(() => {
    const web = ref.current;
    if (!web) return;
    const look = () => setNow({ loading: web.isLoading(), back: web.canGoBack(), forward: web.canGoForward() });
    const moved = (e: Event & { url?: string; isMainFrame?: boolean }) => {
      if (e.isMainFrame === false || !e.url) return;
      setTyped(shownAs(e.url));
      usePanes.getState().update(id, pane(e.url));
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
      ["dom-ready", () => setReady(true)],
      ["page-title-updated", (e: { title: string }) => usePanes.getState().update(id, pane(web.getURL()), e.title === "about:blank" ? undefined : e.title.slice(0, 60))],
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

  // The main process is told which page is this chat's, and from then on passes the agent's commands to it.
  useEffect(() => {
    if (chat && ready && ref.current) void window.keyser.call("pageReady", { chat, contents: ref.current.getWebContentsId() }).catch(() => {});
  }, [chat, ready]);

  const go = (text: string) => {
    const next = address(text);
    if (!next) return;
    setTyped(next);
    if (ref.current) void ref.current.loadURL(next).catch(() => {});
    else {
      setFirst(next);
      usePanes.getState().update(id, pane(next));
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
        <input aria-label="Address" placeholder="Type an address, like localhost:3000" spellCheck={false} autoFocus={!url && !agent} value={typed} onChange={(e) => setTyped(e.target.value)} onFocus={(e) => e.target.select()} />
        <button type="button" className="icon-button" aria-label="Open in your own browser" data-tip="Open in your own browser" disabled={!first} onClick={() => void window.keyser.call("openLink", { url: typed })}><ArrowSquareOut size={14} /></button>
      </form>
      {now.loading && <div className="loading" />}
      {agent && <AgentBar chat={chat} />}
      {failed && <div className="pane-empty"><WifiSlash size={30} weight="light" /><h3>This page did not open</h3><p>{failed}</p><button className="button" onClick={() => go(typed)}>Try again</button></div>}
      {first ? <webview ref={ref as never} className="web-page" src={first} partition={agent ? "persist:agent" : "persist:browser"} style={failed ? { display: "none" } : { display: "flex" }} /> : (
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

/** Says whose page this is, and lets the person take it from the agent and give it back. */
function AgentBar({ chat }: { chat: string | undefined }) {
  const talk = useChats((s) => Object.values(s.chats).find((c) => c.engine === chat));
  const held = useAgentPages((s) => Boolean(chat && s.held[chat]));
  const working = talk?.talk.since != null;
  if (!chat || !talk) return <div className="agent-bar"><CursorClick size={14} /><span className="cut">Keyser's browser. It keeps its own sign-ins, apart from yours.</span></div>;
  return (
    <div className={`agent-bar${held ? " held" : working ? " working" : ""}`} role="status">
      {held ? <HandPalm size={14} /> : working ? <span className="spinner" aria-hidden /> : <CursorClick size={14} />}
      <span className="cut">{held ? "You have this page. Keyser waits until you hand it back." : working ? "Keyser is working in this page. You can watch, or take over." : <>Keyser's page for <b>{talk.title}</b></>}</span>
      <span className="space" />
      {held ? <button className="button main" onClick={() => hold(chat, false)}>Hand back</button> : <button className="button" data-tip="Keyser stops clicking and typing here until you hand the page back" onClick={() => hold(chat, true)}>Take over</button>}
    </div>
  );
}
