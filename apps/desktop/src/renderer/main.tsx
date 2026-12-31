import "@fontsource-variable/inter/opsz.css";
import "@fontsource/commit-mono/400.css";
import "@fontsource/commit-mono/600.css";
import "./styles/tokens.css";
import "./styles/base.css";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { start } from "./state/app.ts";

createRoot(document.getElementById("root")!).render(<App />);
void start();
