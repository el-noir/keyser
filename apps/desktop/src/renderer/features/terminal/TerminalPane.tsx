import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import { serverWatch } from "@/features/browser/servers.ts";
import { errorText } from "@/lib/words.ts";
import { useApp } from "@/state/app.ts";
import { usePanes } from "@/state/panes.ts";
import "./terminal.css";

const DARK: ITheme = {
  background: "#131313", foreground: "#d6d6d4", cursor: "#b3b3b1", cursorAccent: "#131313", selectionBackground: "#5b86b566",
  black: "#2c2c2c", red: "#e2918b", green: "#8ccb92", yellow: "#dcbf83", blue: "#7fb6ea", magenta: "#c69be0", cyan: "#79c8bd", white: "#d6d6d4",
  brightBlack: "#858583", brightRed: "#efaaa5", brightGreen: "#a5dcab", brightYellow: "#ebd3a0", brightBlue: "#a0caf2", brightMagenta: "#d8b6ec", brightCyan: "#98d9d0", brightWhite: "#ffffff",
};
const LIGHT: ITheme = {
  background: "#f6f6f4", foreground: "#2a2a28", cursor: "#4e4e4c", cursorAccent: "#f6f6f4", selectionBackground: "#5b86b544",
  black: "#1c1c1b", red: "#b3362e", green: "#22763a", yellow: "#8a5a00", blue: "#1f63b5", magenta: "#8431b0", cyan: "#0b766c", white: "#74746f",
  brightBlack: "#74746f", brightRed: "#c9483f", brightGreen: "#2f8b49", brightYellow: "#a06d10", brightBlue: "#3377c9", brightMagenta: "#9646c1", brightCyan: "#1a897f", brightWhite: "#1c1c1b",
};

/** The person's own shell. It ends when its tab is closed. */
export function TerminalPane({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const term = new Terminal({ fontFamily: '"Commit Mono", Consolas, monospace', fontSize: 12.8, lineHeight: 1.25, cursorBlink: true, allowProposedApi: false, scrollback: 10_000, theme: useApp.getState().dark ? DARK : LIGHT });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon((_, url) => usePanes.getState().openBrowser(url)));
    let shell: string | undefined;
    let gone = false;
    /** What arrived before the shell's own id was known. */
    let early: { id: string; data: string }[] = [];
    const noteServers = serverWatch();
    const write = (data: string) => {
      term.write(data);
      noteServers(data);
    };
    const offs = [
      window.keyser.on("terminal", (e) => (shell === undefined ? early.push(e) : e.id === shell && write(e.data))),
      window.keyser.on("terminalEnd", (e) => e.id === shell && usePanes.getState().close(id)),
      useApp.subscribe((now, before) => {
        if (now.dark !== before.dark) term.options.theme = now.dark ? DARK : LIGHT;
      }),
    ];
    // Ctrl+C copies when something is selected, and stops the program otherwise. Ctrl+V is left to the browser, which pastes.
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown" || !e.ctrlKey || e.altKey || e.metaKey) return true;
      if (e.key.toLowerCase() === "c" && term.hasSelection()) {
        void navigator.clipboard.writeText(term.getSelection());
        term.clearSelection();
        return false;
      }
      return e.key.toLowerCase() !== "v" && e.key !== "`";
    });
    // The tab is named after the last command typed at a prompt, which says more than the name of the shell.
    term.onData((data) => {
      if (data !== "\r") return;
      const { active } = term.buffer;
      const row = active.baseY + active.cursorY;
      // The last letters may still be on their way back from the shell.
      setTimeout(() => nameAfter(row), 80);
    });
    const nameAfter = (row: number) => {
      const typed = /^\S.*?[>$#%❯]\s?(\S.*)$/.exec(term.buffer.active.getLine(row)?.translateToString(true) ?? "")?.[1];
      if (typed) usePanes.getState().update(id, { kind: "terminal" }, typed.slice(0, 40));
    };
    term.onData((data) => shell && void window.keyser.call("terminalWrite", { id: shell, data }));
    term.onResize(({ cols, rows }) => shell && void window.keyser.call("terminalSize", { id: shell, cols, rows }));

    const open = async () => {
      await document.fonts.load('12.8px "Commit Mono"');
      if (gone || !ref.current) return;
      term.open(ref.current);
      fit.fit();
      term.focus();
      try {
        const made = await window.keyser.call("terminalOpen", { cols: term.cols, rows: term.rows });
        if (gone) return void window.keyser.call("terminalClose", { id: made.id });
        shell = made.id;
        usePanes.getState().update(id, { kind: "terminal" }, made.shell);
        for (const e of early) if (e.id === shell) write(e.data);
        early = [];
      } catch (e) {
        term.write(`The terminal could not be opened: ${errorText(e)}`);
      }
    };
    void open();
    const watch = new ResizeObserver(() => ref.current?.clientWidth && fit.fit());
    watch.observe(ref.current!);
    return () => {
      gone = true;
      watch.disconnect();
      for (const off of offs) off();
      if (shell) void window.keyser.call("terminalClose", { id: shell });
      term.dispose();
    };
  }, []);
  return <div className="pane"><div className="terminal" ref={ref} /></div>;
}
