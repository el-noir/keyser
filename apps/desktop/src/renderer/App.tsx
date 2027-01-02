import { useEffect } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { Overlays } from "./components/Overlays.tsx";
import { ChatView } from "./features/chat/ChatView.tsx";
import { saveFile } from "./features/editor/models.ts";
import { FileTree } from "./features/files/FileTree.tsx";
import { HistoryList } from "./features/history/HistoryList.tsx";
import { PhoneWindow } from "./features/phone/PhoneWindow.tsx";
import { Settings } from "./features/settings/Settings.tsx";
import { EngineTrouble, Onboarding } from "./features/setup/Onboarding.tsx";
import { Setup } from "./features/setup/Setup.tsx";
import { Finder } from "./features/shell/Finder.tsx";
import { Panes, closePane } from "./features/shell/Panes.tsx";
import { Rail } from "./features/shell/Rail.tsx";
import { TitleBar, closeChat } from "./features/shell/TitleBar.tsx";
import { StartScreen } from "./features/start/StartScreen.tsx";
import { held } from "./lib/keys.ts";
import { toggleDock, useApp } from "./state/app.ts";
import { chatNow, useChats } from "./state/chats.ts";
import { usePanes } from "./state/panes.ts";
import "./features/shell/shell.css";

const seam = <Separator className="columns-seam" style={{ width: 6 }} />;
/** What slides into its place reaches over the edge for a moment. With a scrollbar for that, a terminal would start too narrow and be resized while it prints. */
const inPlace = { overflow: "hidden" } as const;

export function App() {
  const { boot, project, dock, settings, setup, finder, onboarding, account, accountTrouble, phone } = useApp();
  const layout = usePanes((s) => s.layout);
  useShortcuts();
  if (!boot) return null;
  return (
    <div className="window">
      <TitleBar />
      {onboarding ? <Onboarding /> : !project && accountTrouble ? <EngineTrouble /> : !project && !account ? <main style={{ background: "var(--chat)" }} /> : project ? (
        <div className="work">
          {/* Settings lie over the work, which goes on underneath: terminals run and edits stay. */}
          <div className="work-area">
            <Group orientation="horizontal" id="columns" inert={settings}>
              <Panel id="chat" minSize="320px" defaultSize={layout ? "40%" : undefined}>{setup ? <Setup /> : <ChatView wide={!layout} />}</Panel>
              {layout && <>{seam}<Panel id="panes" minSize="240px" style={inPlace}><Panes key={project.root} layout={layout} /></Panel></>}
              {dock && <>{seam}<Panel id="dock" minSize="170px" maxSize="50%" defaultSize={dock === "files" ? "230px" : "330px"} groupResizeBehavior="preserve-pixel-size" key={dock} style={inPlace}>{dock === "files" ? <FileTree /> : <HistoryList />}</Panel></>}
            </Group>
            {settings && <Settings />}
          </div>
          <Rail />
        </div>
      ) : <StartScreen />}
      {finder && project && !onboarding && <Finder />}
      {phone && project && !onboarding && <PhoneWindow />}
      <Overlays />
    </div>
  );
}

function useShortcuts() {
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      const app = useApp.getState();
      if (!held(e) || e.altKey || !app.project || app.confirm || app.onboarding) return;
      const key = e.key.toLowerCase();
      const panes = usePanes.getState();
      const act: Record<string, (() => void) | undefined> = {
        p: () => useApp.setState({ finder: !app.finder }),
        k: () => useApp.setState({ finder: !app.finder }),
        t: () => useChats.getState().open(),
        b: () => toggleDock("files"),
        "`": () => panes.openTerminal(),
        ",": () => useApp.setState({ settings: !app.settings }),
        w: () => {
          const pane = document.activeElement?.closest("[data-tabset]") && panes.current();
          const chat = chatNow();
          if (pane) closePane(pane);
          else if (chat) closeChat(chat, () => useChats.getState().close(chat.key));
        },
        s: () => {
          const pane = panes.current();
          if (pane?.startsWith("file:")) void saveFile(pane.slice(5));
        },
      };
      // In a terminal these keys belong to what runs there, apart from the two that open and close panes.
      if (document.activeElement?.closest(".xterm") && key !== "`" && !(e.metaKey && key === "w")) return;
      if (e.shiftKey || !act[key]) return;
      e.preventDefault();
      e.stopPropagation();
      act[key]!();
    };
    addEventListener("keydown", press, true);
    return () => removeEventListener("keydown", press, true);
  }, []);
}
