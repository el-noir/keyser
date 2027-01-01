import { render } from "preact";
import { App } from "./app.tsx";
import { start } from "./phone.ts";

start();
render(<App />, document.getElementById("app")!);
