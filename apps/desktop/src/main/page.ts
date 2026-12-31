// Serves the app's own page from the app's own files, under an address of its own instead of file://.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { net, protocol } from "electron";
import { inside } from "./paths.ts";

const DEV = process.env.ELECTRON_RENDERER_URL;
export const HOME = DEV ?? "app://keyser/index.html";
export const isHome = (url: string) => new URL(url).origin === new URL(HOME).origin && new URL(url).protocol === new URL(HOME).protocol && new URL(url).host === new URL(HOME).host;

// Styles are set from code by the editor and the terminal, so they are the one thing allowed inline.
const POLICY = "default-src 'none'; script-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'";

/** Must run before the app is ready. */
export function declarePage() {
  protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
}

export function servePage() {
  const folder = join(import.meta.dirname, "../renderer");
  protocol.handle("app", async (request) => {
    const { host, pathname } = new URL(request.url);
    try {
      if (host !== "keyser") throw new Error("unknown host");
      const file = await inside(folder, `.${decodeURIComponent(pathname)}`);
      const answer = await net.fetch(pathToFileURL(file).toString());
      const headers = new Headers(answer.headers);
      headers.set("content-security-policy", POLICY);
      headers.set("x-content-type-options", "nosniff");
      return new Response(answer.body, { status: answer.status, headers });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}
