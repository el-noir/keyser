// A long day's work in a few minutes: one chat through thousands of steps, others working beside it, and a record of
// what it does to memory and to how quickly the window answers. Run: node scripts/soak.ts [steps] [chats]
// (after `bun run build`; under xvfb-run on Linux without a screen). Nothing real is touched: the model is a stand-in,
// and the home folder and the project are made for the run and removed after it.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron, type Page } from "@playwright/test";
import { standIn, type Move } from "../test/app/support/model.ts";

const steps = Number(process.argv[2] ?? 2000);
const chats = Number(process.argv[3] ?? 3);
/** About where a model with a window of 128,000 tokens is full, in characters. Past this it refuses, and keyser summarises. */
const FULL = 450_000;

const app = fileURLToPath(new URL("..", import.meta.url));
const top = realpathSync(mkdtempSync(join(tmpdir(), "keyser-soak-")));
const [root, home] = [join(top, "shop"), join(top, "home")];
mkdirSync(root);
mkdirSync(home);
writeFileSync(join(root, "big.txt"), "a line of a long log that goes on and on\n".repeat(5000));
writeFileSync(join(root, "small.txt"), "a short file\n".repeat(20));
const model = await standIn();
writeFileSync(join(home, "providers.json"), JSON.stringify({ lab: { wire: "openai", baseUrl: model.url } }));
writeFileSync(join(home, "config.json"), JSON.stringify({ model: "lab/small", gate: "off", sandbox: "off", approvals: "full-auto" }));

/** The work of one chat: mostly small steps, a big output now and then, and some writing. */
const work = (words: string, total: number) => {
  let done = 0;
  return (_: number, body: string): Move => {
    if (!body.includes('"tools":[{')) return { say: `Notes so far for "${words}": step ${done} of ${total} is done and the rest goes on in the same way.` };
    if (body.length > FULL) return { fail: 400, why: "This model's maximum context length is exceeded." };
    if (done >= total) return { say: `All done with ${words}.` };
    done++;
    const say = done % 7 === 0 ? `Looking at part ${done} of the work, with \`small.txt\` in mind.\n\n- one\n- two\n` : undefined;
    const tool = done % 10 === 0 ? { name: "bash", input: { command: `cat big.txt # ${done}` } } : done % 3 === 0 ? { name: "write", input: { path: `out/${done % 50}.txt`, content: `step ${done}\n`.repeat(30) } } : done % 3 === 1 ? { name: "read", input: { path: "small.txt", offset: (done % 9) + 1 } } : { name: "bash", input: { command: `echo step ${done}` } };
    return { ...(say ? { say } : {}), tool };
  };
};
for (let i = 1; i <= chats; i++) model.always(`work on part ${i}`, work(`work on part ${i}`, i === 1 ? steps : Math.ceil(steps / 4)));

const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/_API_KEY$|^KEYSER_|^SHELL$/.test(k)) env[k] = v;
Object.assign(env, { HOME: home, USERPROFILE: home, KEYSER_HOME: home, KEYSER_APP_DATA: join(top, "app") });
const started = await _electron.launch({ args: [...(process.getuid?.() === 0 ? ["--no-sandbox"] : []), app, root], cwd: app, env });
const page = await started.firstWindow();
page.on("pageerror", (e) => console.log("page error:", e.message));
const dev = await page.context().newCDPSession(page);

const say = async (on: Page, text: string) => {
  const box = on.getByRole("textbox", { name: "Message" });
  await box.fill(text);
  await box.press("Enter");
};
const newChat = () => page.getByRole("button", { name: "New chat", exact: true }).click();

/** Resident memory of the engine's programs, in MB, largest first. Empty on Windows, which has no `ps`. */
const engines = (): string => {
  try {
    const rows = execFileSync("ps", ["-A", "-o", "rss=,args="], { encoding: "utf8", maxBuffer: 1 << 26 }).split("\n").filter((l) => / serve (hub|chat|account)/.test(l) && (l.includes(root) || l.includes(app.slice(0, -1).replace(/apps.desktop$/, ""))));
    return rows.map((l) => ({ mb: Math.round(Number(l.trim().split(/\s+/)[0]) / 1024), kind: / serve (\w+)/.exec(l)![1]! })).sort((a, b) => b.mb - a.mb).map(({ mb, kind }) => `${kind} ${mb}`).join(", ");
  } catch {
    return "";
  }
};
const sample = async (what: string) => {
  const metrics = await started.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ type: m.type, mb: Math.round(m.memory.workingSetSize / 1024) })));
  const mb = (type: string) => metrics.filter((m) => m.type === type).reduce((n, m) => n + m.mb, 0);
  await dev.send("HeapProfiler.collectGarbage").catch(() => {});
  const { usedSize } = await dev.send("Runtime.getHeapUsage");
  const { nodes } = await dev.send("Memory.getDOMCounters");
  console.log(`${String(Math.round(performance.now() / 1000)).padStart(5)} s  ${what.padEnd(26)} window ${mb("Tab")} MB (heap ${Math.round(usedSize / 1e6)}, ${nodes} nodes), main ${mb("Browser")}, ${engines()}`);
};
/** How long the window takes to draw twice, at its worst over a second: what a person feels as sticking. */
const stutter = () => page.evaluate(() => new Promise<number>((resolve) => {
  const until = performance.now() + 3000;
  let [before, worst] = [performance.now(), 0];
  const look = (now: number) => {
    worst = Math.max(worst, now - before);
    before = now;
    if (now > until) resolve(Math.round(worst));
    else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}));
/** From pressing Enter to the answer being on the screen, in a chat that is not working. */
const answered = async (text: string) => {
  model.always(text, () => ({ say: `Answer to ${text}.` }));
  const from = performance.now();
  await say(page, text);
  await page.getByText(`Answer to ${text}.`).waitFor();
  return Math.round(performance.now() - from);
};

await page.getByRole("textbox", { name: "Message" }).waitFor();
await sample("started");
console.log(`        a first message is answered in ${await answered("quick question 0")} ms, and a second in ${await answered("quick question 1")} ms`);
for (let i = chats; i >= 1; i--) {
  await newChat();
  await page.getByText("What are we doing in shop?").waitFor();
  await say(page, `work on part ${i}`);
}
const finished = page.getByText("All done with work on part 1.");
let n = 0;
for (let wait = true; wait; n++) {
  wait = await finished.waitFor({ timeout: 10_000 }).then(() => false, () => true);
  const count = await page.locator(".step-item").count();
  await sample(`${count} lines, sticks ${await stutter()} ms`);
}
console.log(`        in the long chat a message is answered in ${await answered("quick question 2")} ms, then ${await answered("quick question 3")} ms`);
const tab = async (name: RegExp) => {
  const from = performance.now();
  await page.getByRole("tab", { name }).click();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return Math.round(performance.now() - from);
};
console.log(`        going to another chat takes ${await tab(/quick question 0/)} ms, and back ${await tab(/work on part 1/)} ms`);
await sample("at rest");
await started.close().catch(() => {});
console.log("        closed. Starting again on the same chats.");
const from = performance.now();
const again = await _electron.launch({ args: [...(process.getuid?.() === 0 ? ["--no-sandbox"] : []), app, root], cwd: app, env });
const second = await again.firstWindow();
await second.getByText("Answer to quick question 3.").waitFor({ timeout: 60_000 });
console.log(`        the long chat is on the screen ${Math.round(performance.now() - from)} ms after the app was started, with ${await second.locator(".turn").count()} messages`);
await again.close();
model.stop();
rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
