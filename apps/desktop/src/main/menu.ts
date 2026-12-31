// The system menu. On Windows and Linux it is not shown, and only gives the usual editing keys.
import { Menu, app, type MenuItemConstructorOptions } from "electron";
import { AppWindow } from "./window.ts";

export function setMenu() {
  const mac = process.platform === "darwin";
  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [{ role: "appMenu" as const }] : []),
    { label: "File", submenu: [{ label: "New window", accelerator: "CmdOrCtrl+Shift+N", click: () => void new AppWindow().load() }, ...(mac ? [] : [{ role: "quit" as const }])] },
    { role: "editMenu" },
    { label: "View", submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }, ...(app.isPackaged ? [] : [{ role: "reload" as const }, { role: "toggleDevTools" as const }])] },
    // Without the usual Close item: Ctrl+W closes a pane, not the window.
    { label: "Window", submenu: [{ role: "minimize" }, ...(mac ? [{ role: "zoom" as const }, { role: "front" as const }] : [])] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
