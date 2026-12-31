import { CaretDown, Plus, X } from "@phosphor-icons/react";
import { Logo } from "@/components/Logo.tsx";
import { MenuButton, type MenuItem } from "@/components/Menu.tsx";
import { shortcut } from "@/lib/keys.ts";
import { openFolder, pickFolder, useApp } from "@/state/app.ts";
import { useChats, type Chat } from "@/state/chats.ts";

export function TitleBar() {
  const { recent } = useApp();
  // During the first start the window is one thing, with no tabs to offer yet.
  const project = useApp((s) => (s.onboarding ? null : s.project));
  const { chats, order, active, select, close, open } = useChats();
  const others = recent.filter((r) => r.root !== project?.root).slice(0, 6);
  const items: MenuItem[] = [
    { label: "Open folder…", act: pickFolder },
    { label: "New window", act: () => void window.keyser.call("newWindow") },
    ...(others.length ? ["line" as const, { title: "Recent" }, ...others.map((r) => ({ label: r.name, detail: r.root, act: () => openFolder(r.root) }))] : []),
  ];
  return (
    <header className="title-bar">
      <Logo />
      {project && (
        <>
          <MenuButton className="project-name" items={items}><span className="cut">{project.name}</span><CaretDown size={11} className="dim" /></MenuButton>
          <div className="tabs" role="tablist" aria-label="Chats">
            {order.map((key) => <ChatTab key={key} chat={chats[key]!} active={key === active} onSelect={() => select(key)} onClose={() => closeChat(chats[key]!, () => close(key))} />)}
          </div>
          <button className="icon-button" aria-label="New chat" title={`New chat (${shortcut("T")})`} onClick={() => open()}><Plus size={15} /></button>
        </>
      )}
    </header>
  );
}

/** A chat at work is asked about first, because closing it stops the work. */
export function closeChat(chat: Chat, close: () => void) {
  if (chat.talk.since === null) return close();
  useApp.setState({ confirm: { title: "Stop and close this chat?", detail: "Keyser is still working in it. The conversation is kept, and you can open it again from a new chat.", buttons: [{ label: "Stop and close", act: close }, { label: "Keep it open" }] } });
}

function ChatTab({ chat, active, onSelect, onClose }: { chat: Chat; active: boolean; onSelect: () => void; onClose: () => void }) {
  const state = chat.talk.asks.length ? "waiting" : chat.talk.since !== null ? "working" : "";
  return (
    <div className="chat-tab" role="tab" aria-selected={active} tabIndex={active ? 0 : -1} title={chat.title} onClick={onSelect} onAuxClick={(e) => e.button === 1 && onClose()} onKeyDown={(e) => {
      const step = e.key === "ArrowRight" ? "nextElementSibling" : e.key === "ArrowLeft" ? "previousElementSibling" : undefined;
      const next = step && (e.currentTarget[step] as HTMLElement | null);
      if (next) {
        next.click();
        next.focus();
      } else if (e.key === "Enter" && e.target === e.currentTarget) onSelect();
    }}>
      {state && <span className={`dot ${state}`} title={state === "waiting" ? "Waiting for your answer" : "Working"} />}
      <span className="cut">{chat.title}</span>
      <button className="icon-button" aria-label={`Close ${chat.title}`} tabIndex={-1} onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}><X size={12} /></button>
    </div>
  );
}
