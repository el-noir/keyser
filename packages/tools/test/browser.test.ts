import { expect, test } from "bun:test";
import { browserCandidates, findBrowser, launchBrowser } from "../src/browser/cdp.ts";

test("looks for Chrome and Edge where each system keeps them, and AH_BROWSER wins", () => {
  const win = browserCandidates("win32", { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" });
  expect(win).toContain("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");
  expect(win).toContain("C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe");
  expect(browserCandidates("darwin", {})).toContain("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  expect(browserCandidates("linux", { PATH: "/usr/bin:/snap/bin" })).toContain("/snap/bin/chromium");
  expect(findBrowser("linux", { AH_BROWSER: "/custom/chrome", PATH: "/usr/bin" }, () => true)).toBe("/custom/chrome");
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
