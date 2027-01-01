import "@fontsource-variable/inter/opsz.css";
import "@fontsource/commit-mono/400.css";
import "@fontsource/commit-mono/600.css";
import "./styles/tokens.css";
import "./styles/base.css";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { Mini } from "./features/mini/Mini.tsx";
import { start } from "./state/app.ts";

// The same page serves the small window, which shows one thing and starts nothing of its own.
const small = location.hash === "#mini";
createRoot(document.getElementById("root")!).render(small ? <Mini /> : <App />);
if (!small) void start();
