// browser: one tool that drives a web page, so the agent can open the app it is building, see what a page shows,
// click through it and read the console. In a terminal that page is in the Chrome or Edge already on the machine,
// started without a window and with an empty profile: none of the user's logins, history or tabs are in it. In an
// app with a Browser panel it is a page there, which the person watches and can use.
import { ToolError, type Tool, type ToolOutput } from "@agent-harness/core/tools/types.ts";
import { parseWebUrl, WEB_NOTICE } from "@agent-harness/web/fetch.ts";
import { CdpError, type LaunchOptions } from "./cdp.ts";
import { ownPage, type PageHost, type PageLink } from "./page.ts";

const TEXT_CAP = 12_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs in the page. Returns its text with every link, button and field numbered, and keeps those elements for later actions. */
const SNAPSHOT = `(() => {
  const refs = (window.__ahRefs = []);
  const out = [];
  let line = "";
  const flush = () => { const t = line.replace(/\\s+/g, " ").trim(); if (t) out.push(t); line = ""; };
  const BLOCK = /^(P|DIV|SECTION|ARTICLE|MAIN|HEADER|FOOTER|NAV|ASIDE|UL|OL|LI|TABLE|TR|H[1-6]|FORM|BR|PRE|BLOCKQUOTE|DL|DT|DD|FIELDSET|DETAILS|SUMMARY|HR|LABEL|DIALOG)$/;
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|HEAD|META|LINK|IFRAME)$/i;
  const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  const shown = (el) => { const s = getComputedStyle(el); return s.display !== "none" && s.visibility !== "hidden"; };
  const walk = (node) => {
    if (node.nodeType === 3) { line += node.nodeValue; return; }
    if (node.nodeType !== 1) return;
    const el = node, tag = el.tagName, role = el.getAttribute("role");
    if (SKIP.test(tag) || !shown(el)) return;
    let kind = "";
    if (tag === "A" && el.hasAttribute("href")) kind = "link";
    else if (tag === "BUTTON" || role === "button" || (tag === "INPUT" && /^(button|submit|reset)$/.test(el.type))) kind = "button";
    else if (tag === "INPUT" && el.type !== "hidden") kind = el.type === "checkbox" || el.type === "radio" ? el.type : "field";
    else if (tag === "TEXTAREA" || (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable))) kind = "field";
    else if (tag === "SELECT") kind = "select";
    else if (role === "link" || role === "tab" || role === "menuitem" || role === "checkbox" || role === "switch") kind = role;
    if (!kind) {
      const block = BLOCK.test(tag);
      if (block) flush();
      if (/^H[1-6]$/.test(tag)) line += "#".repeat(Number(tag[1])) + " ";
      if (tag === "LI") line += "- ";
      for (const child of el.childNodes) walk(child);
      if (el.shadowRoot) for (const child of el.shadowRoot.childNodes) walk(child);
      if (block) flush();
      return;
    }
    refs.push(el);
    const named = kind === "field" || kind === "select" || kind === "checkbox" || kind === "radio";
    const name = named
      ? clean(el.getAttribute("aria-label") || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute("placeholder") || el.getAttribute("name") || el.id)
      : clean(el.getAttribute("aria-label") || el.innerText || el.value || el.getAttribute("title") || (el.querySelector("img") && el.querySelector("img").alt));
    let state = "";
    if (kind === "field") state = el.type === "password" ? (el.value ? " = (hidden)" : "") : (el.value || (el.isContentEditable && el.innerText) ? ' = "' + clean(el.value || el.innerText) + '"' : "");
    if (kind === "checkbox" || kind === "radio") state = el.checked ? " (checked)" : "";
    if (kind === "select") state = ' = "' + clean(el.selectedOptions[0] && el.selectedOptions[0].text) + '"';
    if (el.disabled) state += " (disabled)";
    line += " [" + refs.length + " " + kind + (name ? ' "' + name + '"' : "") + state + "] ";
  };
  if (document.body) walk(document.body);
  flush();
  return JSON.stringify({ title: document.title, url: location.href, text: out.join("\\n") });
})()`;

/** Runs in the page. Finds the element a target names: a number from the page text, a CSS selector, or its visible words. */
const locate = (target: string) => `(() => {
  const target = ${JSON.stringify(target)};
  const refs = (window.__ahRefs = window.__ahRefs || []);
  if (/^\\d+$/.test(target)) return refs[Number(target) - 1] && refs[Number(target) - 1].isConnected ? Number(target) - 1 : -1;
  let el = null;
  try { el = document.querySelector(target); } catch {}
  if (!el) {
    const want = target.toLowerCase().trim();
    const words = (e) => String(e.getAttribute("aria-label") || e.innerText || e.value || e.getAttribute("placeholder") || "").replace(/\\s+/g, " ").trim().toLowerCase();
    const all = [...document.querySelectorAll("a[href],button,input,textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],label")];
    el = all.find((e) => words(e) === want) || all.find((e) => words(e).includes(want)) || null;
  }
  if (!el) return -1;
  // The words beside a field are its label. What is meant is the field.
  if (el.tagName === "LABEL" && el.control) el = el.control;
  const at = refs.indexOf(el);
  return at >= 0 ? at : refs.push(el) - 1;
})()`;

const boxOf = (index: number) => `(() => {
  const el = window.__ahRefs[${index}];
  el.scrollIntoView({ block: "center", inline: "center" });
  const r = el.getBoundingClientRect();
  const x = r.x + r.width / 2, y = r.y + r.height / 2;
  const top = document.elementFromPoint(x, y);
  return JSON.stringify({ x, y, hit: r.width > 0 && r.height > 0 && Boolean(top) && (top === el || el.contains(top) || top.contains(el)), tag: el.tagName });
})()`;

const fill = (index: number, text: string) => `(() => {
  const el = window.__ahRefs[${index}], text = ${JSON.stringify(text)};
  if (el.tagName === "SELECT") {
    const option = [...el.options].find((o) => o.text.trim().toLowerCase() === text.toLowerCase() || o.value === text);
    if (!option) return "no-option:" + [...el.options].map((o) => o.text.trim()).slice(0, 20).join(", ");
    el.value = option.value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return "selected";
  }
  el.focus();
  if (typeof el.select === "function") el.select();
  else if (el.isContentEditable) document.execCommand("selectAll");
  return "focused";
})()`;

/**
 * Runs in the page. Enters text without the keyboard. In an app the keyboard belongs to whatever the person is
 * typing in, which may be the conversation itself, so keys sent to the page could land there instead.
 */
const enter = (index: number, text: string, submit: boolean) => `(() => {
  const el = window.__ahRefs[${index}], text = ${JSON.stringify(text)};
  el.focus();
  if (el.isContentEditable) {
    document.execCommand("selectAll");
    document.execCommand("insertText", false, text);
  } else {
    const kind = el.tagName === "TEXTAREA" ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(kind.prototype, "value").set.call(el, text);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  if (!${submit}) return;
  const key = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
  const went = el.dispatchEvent(new KeyboardEvent("keydown", key)) && el.dispatchEvent(new KeyboardEvent("keypress", key));
  if (went && el.form && el.tagName !== "TEXTAREA") el.form.requestSubmit();
  el.dispatchEvent(new KeyboardEvent("keyup", key));
})()`;

/** Runs in the page. Shows for a moment where the agent is about to click, so a person watching can follow. */
const mark = (x: number, y: number) => `(() => {
  const dot = document.createElement("div");
  dot.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;left:${x - 14}px;top:${y - 14}px;width:28px;height:28px;border-radius:50%;border:2px solid #f59e0b;background:rgba(245,158,11,.22);box-shadow:0 0 0 1px rgba(0,0,0,.25);transition:transform .45s ease-out,opacity .45s ease-out;";
  (document.body || document.documentElement).appendChild(dot);
  requestAnimationFrame(() => { dot.style.transform = "scale(1.9)"; dot.style.opacity = "0"; });
  setTimeout(() => dot.remove(), 520);
})()`;

/** One page for a session, found or started the first time it is needed. */
export class BrowserSession {
  /** Set by a program that shows the session and has a page of its own, which the person there sees. */
  host: PageHost | undefined;
  /** Called while the agent waits for the person to hand the page back, and again when it goes on. */
  onWaiting: ((waiting: boolean) => void) | undefined;
  /** Set for the length of one tool call. Work that was stopped does nothing more to the page. */
  signal: AbortSignal | undefined;
  private link: PageLink | undefined;
  private starting: Promise<PageLink> | undefined;
  private messages: string[] = [];
  /** Open while the person has taken the page over. */
  private held: { promise: Promise<void>; release: () => void } | undefined;
  private handedBack = false;

  constructor(private launch: LaunchOptions = {}) {}

  private start(): Promise<PageLink> {
    this.starting ??= (async () => {
      // A page the person can see comes first. Without one, the browser on this machine is started out of sight.
      const link = (await this.host?.connect().catch(() => undefined)) ?? (await ownPage(this.launch));
      this.link = link;
      const messages: string[] = (this.messages = []);
      const note = (line: string) => { messages.push(line.slice(0, 600)); if (messages.length > 200) messages.shift(); };
      link.on((method, params) => {
        if (method === "Runtime.consoleAPICalled") {
          const args = (params.args as { value?: unknown; description?: string }[] | undefined) ?? [];
          note(`[${String(params.type)}] ${args.map((a) => (a.value !== undefined ? (typeof a.value === "string" ? a.value : JSON.stringify(a.value)) : a.description ?? "")).join(" ")}`);
        } else if (method === "Runtime.exceptionThrown") {
          const details = params.exceptionDetails as { text?: string; exception?: { description?: string }; url?: string; lineNumber?: number } | undefined;
          note(`[uncaught] ${details?.exception?.description ?? details?.text ?? "error"}${details?.url ? ` (${details.url}:${(details.lineNumber ?? 0) + 1})` : ""}`);
        } else if (method === "Log.entryAdded") {
          const entry = params.entry as { level?: string; text?: string; url?: string } | undefined;
          if (entry?.level === "error" || entry?.level === "warning") note(`[${entry.level}] ${entry.text ?? ""}${entry.url ? ` (${entry.url})` : ""}`);
        } else if (method === "Page.javascriptDialogOpening") {
          // A dialog would hold the page until someone answers it, and the agent cannot. It is accepted and noted.
          note(`[dialog ${String(params.type)}] ${String(params.message)}`);
          void link.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
        }
      });
      for (const domain of ["Page", "Runtime", "Log"]) await link.send(`${domain}.enable`);
      return link;
    })();
    this.starting.catch(() => { this.starting = undefined; });
    return this.starting;
  }

  /** True when a person sees the page the agent is using. */
  get shown(): boolean {
    return this.link?.shown ?? false;
  }

  /**
   * The person takes the page over, or hands it back. While they have it the agent's next action waits, so the two
   * never click at once.
   */
  hold(on: boolean): void {
    if (on && !this.held) {
      let release = () => {};
      this.held = { promise: new Promise<void>((r) => { release = r; }), release };
    } else if (!on && this.held) {
      this.held.release();
      this.held = undefined;
      this.handedBack = true;
    }
  }

  /** One command to the page, once the person is not using it. */
  private async send(method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<Record<string, unknown>> {
    const link = await this.start();
    if (this.held) {
      this.onWaiting?.(true);
      const stopped = new Promise<void>((r) => this.signal?.addEventListener("abort", () => r(), { once: true }));
      while (this.held && !this.signal?.aborted) await Promise.race([this.held.promise, stopped]);
      this.onWaiting?.(false);
    }
    if (this.signal?.aborted) throw new ToolError("Stopped before anything more was done on the page.");
    return link.send(method, params, timeoutMs);
  }

  private once(method: string, timeoutMs: number): Promise<Record<string, unknown> | undefined> {
    return new Promise((resolve) => {
      const off = this.link!.on((name, params) => {
        if (name !== method) return;
        clearTimeout(timer);
        off();
        resolve(params);
      });
      const timer = setTimeout(() => { off(); resolve(undefined); }, timeoutMs);
    });
  }

  /** Said once at the top of the next result, so the agent looks again before it acts on what it remembers. */
  private since(): string {
    if (!this.handedBack) return "";
    this.handedBack = false;
    return "The user used this page themselves and has now handed it back. It may not be where you left it; this is how it is now.\n";
  }

  private async evaluate(expression: string, awaitPromise = false): Promise<unknown> {
    const result = (await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise, userGesture: true })) as { result?: { value?: unknown; description?: string }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    if (result.exceptionDetails) throw new ToolError(`The page reported: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "an error"}`);
    return result.result?.value ?? result.result?.description;
  }

  /** Waits until the page has stopped loading, for when an action may have moved to another page. */
  private async settle(): Promise<void> {
    await sleep(250);
    for (let i = 0; i < 100; i++) {
      try {
        if ((await this.evaluate("document.readyState")) === "complete") break;
      } catch (err) {
        if (this.signal?.aborted) throw err;
        // The page is between two documents; ask again.
      }
      await sleep(100);
    }
    await sleep(100);
  }

  async open(url: string): Promise<string> {
    const link = await this.start();
    await link.show?.();
    const loaded = this.once("Page.loadEventFired", 30_000);
    const result = (await this.send("Page.navigate", { url })) as { errorText?: string };
    if (result.errorText) throw new ToolError(`Could not open ${url}: ${result.errorText}.${/REFUSED|NOT_RESOLVED|TIMED_OUT/.test(result.errorText) ? " Check the address, and that the server is running." : ""}`);
    await loaded;
    await this.settle();
    return this.read();
  }

  async read(): Promise<string> {
    let raw: unknown;
    for (let attempt = 0; ; attempt++) {
      try {
        raw = await this.evaluate(SNAPSHOT);
        break;
      } catch (err) {
        if (attempt >= 3 || this.signal?.aborted) throw err;
        await sleep(300);
      }
    }
    const { title, url, text } = JSON.parse(String(raw)) as { title: string; url: string; text: string };
    const errors = this.messages.filter((m) => /^\[(error|uncaught)\]/.test(m)).length;
    const body = text.length > TEXT_CAP ? `${text.slice(0, TEXT_CAP)}\n[... the page goes on. Use action "script" to pull out the part you need ...]` : text;
    return `${this.since()}${WEB_NOTICE}\nURL: ${url}\nTitle: ${title}${errors ? `\nConsole: ${errors} error${errors === 1 ? "" : "s"} so far (action "console" shows them)` : ""}\n\n${body || "(the page shows no text)"}`;
  }

  private async find(target: string): Promise<number> {
    if (!target.trim()) throw new ToolError('Give a target: the number in brackets from the page text, a CSS selector, or the words on the element.');
    const index = Number(await this.evaluate(locate(target.trim())));
    if (index < 0) throw new ToolError(`Nothing on the page matches "${target}". Use action "read" to see the page as it is now; the numbers change when the page does.`);
    return index;
  }

  async click(target: string): Promise<string> {
    const index = await this.find(target);
    const box = JSON.parse(String(await this.evaluate(boxOf(index)))) as { x: number; y: number; hit: boolean };
    if (box.hit) {
      if (this.shown) {
        await this.evaluate(mark(Math.round(box.x), Math.round(box.y))).catch(() => {});
        await sleep(220);
      }
      const mouse = { x: box.x, y: box.y, button: "left", clickCount: 1 };
      await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
      await this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...mouse });
      await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...mouse });
    } else {
      // Covered or without a size: the page's own click still reaches it.
      await this.evaluate(`window.__ahRefs[${index}].click()`);
    }
    await this.settle();
    return this.read();
  }

  async type(target: string, text: string, submit: boolean): Promise<string> {
    const index = await this.find(target);
    const how = String(await this.evaluate(fill(index, text)));
    if (how.startsWith("no-option:")) throw new ToolError(`That list has no choice "${text}". Choices: ${how.slice(10)}.`);
    if (this.shown) {
      if (how === "focused") await this.evaluate(enter(index, text, submit));
      else if (submit) await this.evaluate(`window.__ahRefs[${index}].form && window.__ahRefs[${index}].form.requestSubmit()`);
      await this.settle();
      return this.read();
    }
    if (how === "focused") await this.send("Input.insertText", { text });
    if (submit) {
      const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
      await this.send("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...key });
      await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    }
    await this.settle();
    return this.read();
  }

  async screenshot(): Promise<ToolOutput> {
    const link = await this.start();
    // A page behind another tab is not drawn, so it is brought forward first.
    await link.show?.();
    const shot = (await this.send("Page.captureScreenshot", { format: "jpeg", quality: 70 })) as { data: string };
    const [where, width] = String(await this.evaluate("location.href + ' ' + window.innerWidth")).split(" ");
    return { text: `${this.since()}A picture of ${where} as it looks now, ${width} pixels wide.${this.shown ? " The user sees this picture in the conversation, and the page itself in the Browser panel." : ""}`, images: [{ mime: "image/jpeg", data: shot.data }] };
  }

  async console(): Promise<string> {
    await this.start();
    const lines = this.messages.splice(0);
    return lines.length ? `${WEB_NOTICE}\n${lines.join("\n")}` : "The console is empty since your last look.";
  }

  async script(code: string): Promise<string> {
    if (!code.trim()) throw new ToolError("Give the JavaScript to run in text.");
    const value = await this.evaluate(code, true);
    const text = value === undefined ? "undefined" : typeof value === "string" ? value : JSON.stringify(value, null, 2);
    return `${WEB_NOTICE}\n${text.length > TEXT_CAP ? `${text.slice(0, TEXT_CAP)}\n[... cut ...]` : text}`;
  }

  get started(): boolean {
    return this.link !== undefined;
  }

  /** Lets go of the page. Returns true when it was one a person sees, which stays open. */
  async close(): Promise<boolean> {
    const link = this.link;
    this.link = this.starting = undefined;
    await link?.close();
    return link?.shown ?? false;
  }

  /** Stops the browser without waiting. Safe to call while the process is exiting. */
  kill(): void {
    this.link?.kill();
    this.link = this.starting = undefined;
  }
}

export interface BrowserToolOptions {
  /** Only pages on this machine may be opened. Set when the web is turned off for the session. */
  localOnly?: boolean;
  /** Called when a page that is not on this machine has been opened. */
  onWeb?: () => void;
  /** The session is shown by a program with a Browser panel, where the person watches the page and can use it. */
  panel?: boolean;
}

const LOCAL = /^(localhost|127(?:\.\d+){3}|\[::1\]|.+\.localhost)$/i;
const PANEL = "This browser is the Browser panel of the Keyser desktop app, beside the conversation. The user watches every page you open and every click there, can use the page too, and can take it over, for instance to sign in; your next action then waits until they hand it back. Never say the browser is hidden or has no window. ";
const ACTIONS = ["open", "read", "click", "type", "screenshot", "console", "script", "close"];

export function browserTool(session: BrowserSession, opts: BrowserToolOptions = {}): Tool {
  return {
    // Calls act on one page in order, so they never run side by side.
    readOnly: false,
    asks: true,
    spec: {
      name: "browser",
      description: (opts.panel ? PANEL : "") +
        'Drive a real browser to check a web app as a user would: "open" a url, "read" the page again, "click" a target, "type" text into a target, take a "screenshot", read the "console" (errors and logs since your last look), run a "script" in the page, or "close" it. open, read, click and type return the page as text with every link, button and field numbered like [3 button "Save"]; use that number as the target. Prefer it over web_fetch only when a page needs JavaScript or you must interact with it.',
      schema: {
        type: "object",
        properties: {
          action: { type: "string", description: ACTIONS.join(", ") },
          url: { type: "string", description: "For open: the address, such as http://localhost:3000" },
          target: { type: "string", description: "For click and type: the number from the page text, a CSS selector, or the words on the element" },
          text: { type: "string", description: "For type: the text to enter, or the choice to pick in a list. For script: the JavaScript to run" },
          submit: { type: "boolean", description: "For type: press Enter afterwards" },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    async run(input, ctx) {
      const action = String(input.action ?? "");
      session.signal = ctx?.signal;
      try {
        switch (action) {
          case "open": {
            const url = parseWebUrl(String(input.url ?? ""));
            const local = LOCAL.test(url.hostname);
            if (opts.localOnly && !local) throw new ToolError("The web is turned off for this session, so the browser opens only pages on this machine, such as http://localhost:3000.");
            const page = await session.open(url.href);
            if (!local) opts.onWeb?.();
            return page;
          }
          case "read":
            return await session.read();
          case "click":
            return await session.click(String(input.target ?? ""));
          case "type":
            return await session.type(String(input.target ?? ""), String(input.text ?? ""), input.submit === true);
          case "screenshot":
            return await session.screenshot();
          case "console":
            return await session.console();
          case "script":
            return await session.script(String(input.text ?? ""));
          case "close":
            return (await session.close()) ? "You have let go of the page. It stays open in the Browser panel for the user." : "The browser is closed. The next open starts a new one, with nothing kept.";
          default:
            throw new ToolError(`action must be one of: ${ACTIONS.join(", ")}.`);
        }
      } catch (err) {
        if (err instanceof CdpError) {
          // A browser that died takes its page with it; the next call starts a new one.
          if (/closed|connection/i.test(err.message)) session.kill();
          throw new ToolError(err.message);
        }
        throw err;
      }
    },
  };
}
