// Changing who answers, from Settings, beside the open project.
import { finishSetup, useApp } from "@/state/app.ts";
import { Connect } from "./Connect.tsx";
import "./setup.css";

export function Setup() {
  return (
    <main className="setup">
      <Connect intro={<><h1>Which model should Keyser use?</h1><p>Pick who you have an account or a key with. New chats start with the model you choose.</p></>} onDone={() => void finishSetup()} onCancel={() => useApp.setState({ setup: false })} />
    </main>
  );
}
