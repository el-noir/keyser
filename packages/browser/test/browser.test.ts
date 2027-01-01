import { expect, test } from "bun:test";
import { browserCandidates, findBrowser, launchBrowser } from "../src/cdp.ts";

test("looks for Chrome and Edge where each system keeps them, and KEYSER_BROWSER wins", () => {
  const win = browserCandidates("win32", { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" });
  expect(win).toContain("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");
  expect(win).toContain("C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe");
  expect(browserCandidates("darwin", {})).toContain("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  expect(browserCandidates("linux", { PATH: "/usr/bin:/snap/bin" })).toContain("/snap/bin/chromium");
  expect(findBrowser("linux", { KEYSER_BROWSER: "/custom/chrome", PATH: "/usr/bin" }, () => true)).toBe("/custom/chrome");
  expect(findBrowser("linux", { PATH: "/usr/bin" }, () => false)).toBeUndefined();
});

const browser = findBrowser();
// CI machines come with a browser, so there a missing one is a failure, not a skip.
test.skipIf(!browser && !process.env.CI)("starts the installed browser, opens a page, runs script in it and takes a picture", async () => {
  expect(browser).toBeDefined();
  const running = await launchBrowser();
  try {
    const { cdp } = running;
    const { targetId } = (await cdp.send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
    const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
    await cdp.send("Page.enable", {}, sessionId);
    const loaded = cdp.once("Page.loadEventFired", sessionId, 20_000);
    await cdp.send("Page.navigate", { url: `data:text/html,${encodeURIComponent("<title>Probe</title><h1 id=a>Hello</h1><button onclick=\"document.title='clicked'\">Go</button>")}` }, sessionId);
    await loaded;
    const evaluate = async (expression: string) => ((await cdp.send("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result as { value: unknown }).value;
    expect(await evaluate("document.title")).toBe("Probe");
    expect(await evaluate("document.querySelector('#a').textContent")).toBe("Hello");
    await evaluate("document.querySelector('button').click()");
    expect(await evaluate("document.title")).toBe("clicked");
    const shot = (await cdp.send("Page.captureScreenshot", { format: "png" }, sessionId)) as { data: string };
    expect(Buffer.from(shot.data, "base64").subarray(1, 4).toString()).toBe("PNG");
    console.log(`browser: ${running.path} on ${process.platform}`);
  } finally {
    await running.close();
  }
}, 60_000);

const APP = `<!doctype html><title>Todo app</title>
<h1>Todos</h1>
<nav><a href="/about">About us</a></nav>
<form onsubmit="event.preventDefault(); add()">
  <label for="new">New todo</label> <input id="new" placeholder="What needs doing?">
  <select id="prio" aria-label="Priority"><option>Low</option><option>High</option></select>
  <button type="submit">Add</button>
</form>
<ul id="list"></ul>
<button id="boom" onclick="console.error('save failed', 500); nothere()">Save all</button>
<div style="display:none">secret hidden text</div>
<script>
  function add() {
    const li = document.createElement("li");
    li.textContent = document.getElementById("new").value + " (" + document.getElementById("prio").value + ")";
    document.getElementById("list").append(li);
    document.getElementById("new").value = "";
    console.log("added", li.textContent);
  }
</script>`;

test.skipIf(!browser && !process.env.CI)("the browser tool opens an app, fills a form, clicks, reads the console and takes a picture", async () => {
  const { BrowserSession, browserTool } = await import("../src/tool.ts");
  const app = Bun.serve({ port: 0, fetch: (request) => new Response(new URL(request.url).pathname === "/about" ? "<title>About</title><p>We make lists.</p>" : APP, { headers: { "content-type": "text/html" } }) });
  const session = new BrowserSession();
  const seenWeb: number[] = [];
  const tool = browserTool(session, { onWeb: () => seenWeb.push(1) });
  const ctx = {} as never;
  const run = async (input: Record<string, unknown>) => {
    const out = await tool.run(input, ctx);
    return typeof out === "string" ? out : out.text;
  };
  try {
    const url = `http://localhost:${app.port}/`;
    const page = await run({ action: "open", url });
    expect(page).toContain(`URL: ${url}\nTitle: Todo app\n\n# Todos\n[1 link "About us"]`);
    expect(page).toContain('[2 field "New todo"]');
    expect(page).toContain('[3 select "Priority" = "Low"]');
    expect(page).toContain('[4 button "Add"]');
    expect(page).not.toContain("secret hidden text");
    // A page on this machine is not the web.
    expect(seenWeb).toEqual([]);

    await run({ action: "type", target: "3", text: "High" });
    const added = await run({ action: "type", target: "2", text: "Buy milk", submit: true });
    expect(added).toContain("- Buy milk (High)");
    // By the words on it, and by a CSS selector.
    await run({ action: "type", target: "#new", text: "Walk dog" });
    expect(await run({ action: "click", target: "Add" })).toContain("- Walk dog (High)");

    const broken = await run({ action: "click", target: "Save all" });
    expect(broken).toContain("Console: 2 errors so far");
    const log = await run({ action: "console" });
    expect(log).toContain("[log] added Buy milk (High)");
    expect(log).toContain("[error] save failed 500");
    expect(log).toContain("[uncaught] ReferenceError: nothere is not defined");
    expect(await run({ action: "console" })).toBe("The console is empty since your last look.");

    expect(await run({ action: "script", text: "document.querySelectorAll('#list li').length" })).toEndWith("\n2");
    await expect(tool.run({ action: "script", text: "nope()" }, ctx)).rejects.toThrow("ReferenceError");
    await expect(tool.run({ action: "click", target: "Delete everything" }, ctx)).rejects.toThrow('Nothing on the page matches "Delete everything"');
    await expect(tool.run({ action: "type", target: "Priority", text: "Urgent" }, ctx)).rejects.toThrow('That list has no choice "Urgent". Choices: Low, High.');

    // A link moves to another page, and the new page comes back.
    expect(await run({ action: "click", target: "1" })).toContain("Title: About\n\nWe make lists.");
    const shot = await tool.run({ action: "screenshot" }, ctx);
    expect(typeof shot === "string" ? [] : shot.images!.map((i) => [i.mime, Buffer.from(i.data, "base64").subarray(0, 2).toString("hex")])).toEqual([["image/jpeg", "ffd8"]]);

    // A port nothing listens on any more.
    const gone = Bun.serve({ port: 0, fetch: () => new Response("") });
    const dead = gone.port;
    gone.stop(true);
    await expect(tool.run({ action: "open", url: `http://localhost:${dead}/` }, ctx)).rejects.toThrow("Check the address, and that the server is running.");
    await expect(tool.run({ action: "open", url: "file:///etc/passwd" }, ctx)).rejects.toThrow();
    await expect(browserTool(session, { localOnly: true }).run({ action: "open", url: "https://example.com" }, ctx)).rejects.toThrow("The web is turned off for this session");
    await expect(tool.run({ action: "dance" }, ctx)).rejects.toThrow("action must be one of");
    expect(await run({ action: "close" })).toContain("The browser is closed.");
    expect(session.started).toBe(false);
  } finally {
    await session.close();
    app.stop(true);
  }
}, 90_000);

test.skipIf(!browser && !process.env.CI)("a page a person sees: text goes in without the keyboard, and the agent waits while the person has the page", async () => {
  const { BrowserSession, browserTool } = await import("../src/tool.ts");
  const { ownPage } = await import("../src/page.ts");
  const app = Bun.serve({ port: 0, fetch: () => new Response(APP, { headers: { "content-type": "text/html" } }) });
  const session = new BrowserSession();
  const sent: string[] = [];
  let shows = 0;
  // Stands in for an app's Browser panel: the same kind of page, marked as one a person sees.
  session.host = {
    connect: async () => {
      const page = await ownPage();
      return { ...page, shown: true, send: (method, params, timeoutMs) => (sent.push(method), page.send(method, params, timeoutMs)), show: async () => void shows++ };
    },
  };
  const waits: boolean[] = [];
  session.onWaiting = (on) => waits.push(on);
  const tool = browserTool(session, { panel: true });
  expect(tool.spec.description).toStartWith("This browser is the Browser panel of the Keyser desktop app");
  const run = async (input: Record<string, unknown>, signal?: AbortSignal) => {
    const out = await tool.run(input, { signal } as never);
    return typeof out === "string" ? out : out.text;
  };
  try {
    await run({ action: "open", url: `http://localhost:${app.port}/` });
    expect(session.shown).toBe(true);
    // The field is named by its label, and no key is sent that could land where the person is typing.
    expect(await run({ action: "type", target: "New todo", text: "Buy milk", submit: true })).toContain("- Buy milk (Low)");
    expect(sent.filter((m) => m.startsWith("Input.")).filter((m) => m !== "Input.dispatchMouseEvent")).toEqual([]);

    session.hold(true);
    let done = false;
    const clicking = run({ action: "click", target: "Add" }).then((page) => ((done = true), page));
    await new Promise((r) => setTimeout(r, 400));
    expect(done).toBe(false);
    expect(waits).toEqual([true]);
    session.hold(false);
    expect(await clicking).toStartWith("The user used this page themselves and has now handed it back.");
    // Said once.
    expect(await run({ action: "read" })).not.toContain("handed it back");

    // Work that is stopped while the person has the page does nothing more to it.
    session.hold(true);
    const stop = new AbortController();
    const stopped = run({ action: "click", target: "Add" }, stop.signal);
    setTimeout(() => stop.abort(), 100);
    await expect(stopped).rejects.toThrow("Stopped before anything more was done on the page.");
    session.hold(false);

    expect((await run({ action: "screenshot" }))).toContain("The user sees this picture in the conversation");
    expect(shows).toBeGreaterThanOrEqual(2);
    expect(await run({ action: "close" })).toContain("It stays open in the Browser panel");
  } finally {
    await session.close();
    app.stop(true);
  }
}, 90_000);

test.skipIf(!browser && !process.env.CI)("with no page to be had from the app, the agent uses a browser of its own", async () => {
  const { BrowserSession } = await import("../src/tool.ts");
  const session = new BrowserSession();
  session.host = { connect: async () => undefined };
  try {
    expect(await session.script("1 + 1")).toEndWith("\n2");
    expect(session.shown).toBe(false);
    session.kill();
    session.host = { connect: () => Promise.reject(new Error("The app did not show its browser in time.")) };
    expect(await session.script("2 + 2")).toEndWith("\n4");
  } finally {
    await session.close();
  }
}, 90_000);
