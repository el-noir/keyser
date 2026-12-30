import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { executeCalls, type Tool, type ToolContext } from "@agent-harness/core/tools/index.ts";
import { profile, tmp } from "../../core/test/helpers.ts";
import { webFetchTool, parseWebUrl, WEB_NOTICE } from "../src/web/fetch.ts";
import { decodeEntities, htmlToText, pageTitle } from "../src/web/html.ts";
import { addressKind, hostKind } from "../src/web/net.ts";
import { SEARCH_SERVICES, claudeSearch, formatResults, parseDuckDuckGo, webSearchTool, type SearchSource } from "../src/web/search.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

function ctx(over = {}): ToolContext {
  const cwd = tmp();
  return { cwd, profile: profile({ vision: true, ...over }), spillDir: join(cwd, ".spill") };
}
const call = async (tool: Tool, input: Record<string, unknown>, c = ctx()) => (await executeCalls([{ id: "1", name: tool.spec.name, input }], [tool], c))[0]!;

describe("page to text", () => {
  test("keeps headings, links, lists and code, and drops what a reader never sees", () => {
    const html = `<html><head><title>Guide &amp; notes</title><style>p{color:red}</style></head><body>
      <nav><a href="/">Home</a></nav>
      <h1>Install</h1><p>Run   the <b>installer</b> from <a href="/docs/start?x=1&amp;y=2">the docs</a>.</p>
      <ul><li>One</li><li>Two <code>x &lt; y</code></li></ul>
      <pre>line 1
  line 2</pre>
      <script>alert("no")</script><footer>© nobody</footer></body></html>`;
    expect(pageTitle(html)).toBe("Guide & notes");
    expect(htmlToText(html, "https://example.com/a/b")).toBe("# Install\n\nRun the installer from [the docs](https://example.com/docs/start?x=1&y=2).\n\n- One\n- Two `x < y`\n\n```\nline 1\n  line 2\n```");
  });

  test("prefers the page's main content when it marks one", () => {
    const filler = "Real words here. ".repeat(20);
    const html = `<body><div>cookie banner</div><main><h2>Topic</h2><p>${filler}</p></main><div>related links</div></body>`;
    const text = htmlToText(html);
    expect(text).toStartWith("## Topic");
    expect(text).not.toContain("cookie");
    expect(text).not.toContain("related");
  });

  test("a tag whose attribute holds a > does not leak into the text", () => {
    expect(htmlToText(`<ul><li><a data-action="keydown->tabs#key" aria-label="Go > there" href="/x">Description</a></li></ul>`, "https://e.test")).toBe("- [Description](https://e.test/x)");
  });

  test("decodes named and numbered entities and leaves unknown ones alone", () => {
    expect(decodeEntities("a &amp; b &#65; &#x42; &nope; &mdash;")).toBe("a & b A B &nope; —");
  });
});

describe("addresses", () => {
  test("tells public, loopback and private addresses apart", () => {
    expect(addressKind("8.8.8.8")).toBe("public");
    expect(addressKind("127.0.0.1")).toBe("loopback");
    expect(addressKind("::1")).toBe("loopback");
    for (const ip of ["10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) expect(addressKind(ip)).toBe("private");
    expect(addressKind("172.32.0.1")).toBe("public");
  });

  test("a name is as private as the most private address it resolves to", async () => {
    expect(await hostKind("mixed.test", async () => ["8.8.8.8", "10.0.0.5"])).toBe("private");
    expect(await hostKind("localhost")).toBe("loopback");
    expect(await hostKind("nowhere.test", async () => { throw new Error("ENOTFOUND"); })).toBe("unknown");
    expect(await hostKind("[::1]")).toBe("loopback");
  });

  test("only web addresses without a login are accepted, and a bare name means https", () => {
    expect(parseWebUrl("example.com/a").href).toBe("https://example.com/a");
    expect(() => parseWebUrl("file:///etc/passwd")).toThrow("Only http and https");
    expect(() => parseWebUrl("https://user:pw@example.com")).toThrow("user name or password");
    expect(() => parseWebUrl("http://")).toThrow("not a web address");
  });
});

describe("web_fetch", () => {
  const big = "<p>" + "word ".repeat(3000) + "</p>";
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/page") return new Response(`<html><head><title>Hello</title></head><body><h1>Hi</h1><p>See <a href="next">next</a>.</p></body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
      if (path === "/moved") return new Response(null, { status: 302, headers: { location: "/page" } });
      if (path === "/loop") return new Response(null, { status: 302, headers: { location: "/loop" } });
      if (path === "/json") return Response.json({ ok: true });
      if (path === "/png") return new Response(PNG, { headers: { "content-type": "image/png" } });
      if (path === "/zip") return new Response(Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0]), { headers: { "content-type": "application/zip" } });
      if (path === "/big") return new Response(big, { headers: { "content-type": "text/html" } });
      if (path === "/app") return new Response(`<html><body><div id="root"></div><script>${"x=1;".repeat(2000)}</script></body></html>`, { headers: { "content-type": "text/html" } });
      return new Response("gone", { status: 404, statusText: "Not Found" });
    },
  });
  afterAll(() => server.stop(true));
  const base = `http://127.0.0.1:${server.port}`;

  test("returns a page as text, marked as web content, with its links made absolute", async () => {
    const seen: string[] = [];
    const r = await call(webFetchTool({ onFetched: (h) => seen.push(h) }), { url: `${base}/page` });
    expect(r.isError).toBe(false);
    expect(r.output).toBe(`${WEB_NOTICE}\nURL: ${base}/page\nTitle: Hello\n\n# Hi\n\nSee [next](${base}/next).`);
    expect(seen).toEqual(["127.0.0.1"]);
  });

  test("follows redirects, and gives up on a loop", async () => {
    expect((await call(webFetchTool(), { url: `${base}/moved` })).output).toContain(`URL: ${base}/page`);
    const loop = await call(webFetchTool(), { url: `${base}/loop` });
    expect(loop.isError).toBe(true);
    expect(loop.output).toContain("redirected more than 5 times");
  });

  test("passes plain text and JSON through, and explains a missing page", async () => {
    expect((await call(webFetchTool(), { url: `${base}/json` })).output).toEndWith('{"ok":true}');
    const gone = await call(webFetchTool(), { url: `${base}/nope` });
    expect(gone.isError).toBe(true);
    expect(gone.output).toContain("answered 404");
    expect(gone.output).toContain("does not exist");
  });

  test("a picture comes back as a picture, and other binary files are refused with a way forward", async () => {
    const picture = await call(webFetchTool(), { url: `${base}/png` });
    expect(picture.images).toEqual([{ mime: "image/png", data: PNG.toString("base64") }]);
    const zip = await call(webFetchTool(), { url: `${base}/zip` });
    expect(zip.isError).toBe(true);
    expect(zip.output).toContain("curl -LO");
  });

  test("a long page is cut and the whole text is saved to a file", async () => {
    const r = await call(webFetchTool(), { url: `${base}/big` });
    expect(r.output.length).toBeLessThan(5000);
    expect(r.output).toContain("characters omitted. Full output:");
  });

  test("says when a page is empty without its JavaScript", async () => {
    expect((await call(webFetchTool(), { url: `${base}/app` })).output).toContain("without running its JavaScript");
  });

  test("refuses addresses inside a private network, and a public page that redirects to this machine", async () => {
    const lookup = async (host: string) => (host === "router.test" ? ["192.168.1.1"] : ["93.184.216.34"]);
    const fakeFetch = (async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1:1/admin" } })) as unknown as typeof fetch;
    const router = await call(webFetchTool({ lookup, fetch: fakeFetch }), { url: "http://router.test/" });
    expect(router.output).toContain("inside a private network");
    const bounce = await call(webFetchTool({ lookup, fetch: fakeFetch }), { url: "https://public.test/" });
    expect(bounce.isError).toBe(true);
    expect(bounce.output).toContain("on this machine. That is refused");
    const meta = await call(webFetchTool({ lookup, fetch: fakeFetch }), { url: "http://169.254.169.254/latest/meta-data" });
    expect(meta.output).toContain("inside a private network");
  });

  test("asks before it runs, although it changes nothing", () => {
    const tool = webFetchTool();
    expect(tool.readOnly).toBe(true);
    expect(tool.asks).toBe(true);
  });
});

describe("web_search", () => {
  const fake = (name: string, answer: () => Promise<{ results: { title: string; url: string; snippet: string }[]; summary?: string }>): SearchSource => ({ name, search: answer });

  test("lists results with a notice, and points at web_fetch", async () => {
    const tool = webSearchTool([fake("Test", async () => ({ results: [{ title: "Bun 1.4", url: "https://bun.sh/blog", snippet: "Released   today" }] }))]);
    expect((await call(tool, { query: "bun release" })).output).toBe(`${WEB_NOTICE}\nResults for "bun release" from Test:\n\n1. Bun 1.4\n   https://bun.sh/blog\n   Released today\n\nRead a result in full with web_fetch.`);
  });

  test("moves to the next source when one fails, and says why", async () => {
    let told = 0;
    const tool = webSearchTool([fake("First", async () => { throw new Error("First: its usage limit is reached"); }), fake("Second", async () => ({ results: [{ title: "T", url: "https://t.test", snippet: "" }] }))], () => told++);
    const r = await call(tool, { query: "q" });
    expect(r.isError).toBe(false);
    expect(r.output).toContain('from Second:');
    expect(r.output).toEndWith("[First: its usage limit is reached, so this came from Second.]");
    expect(told).toBe(1);
  });

  test("when every source fails the error names each failure and how to add a key", async () => {
    const r = await call(webSearchTool([fake("A", async () => { throw new Error("A down"); }), fake("B", async () => { throw new Error("B down"); })]), { query: "q" });
    expect(r.isError).toBe(true);
    expect(r.output).toBe("Web search failed. A down; B down. The user can add a search key with: keyser login search");
  });

  test("no results is said plainly", () => {
    expect(formatResults("zzz", "Test", { results: [] })).toBe('No results for "zzz" from Test. Try other words.');
  });

  test("each keyed service sends its key the way that service expects and reads its reply", async () => {
    const replies: Record<string, unknown> = {
      "api.search.brave.com": { web: { results: [{ title: "B", url: "https://b.test", description: "brave says" }] } },
      "api.tavily.com": { results: [{ title: "T", url: "https://t.test", content: "tavily says" }] },
      "api.exa.ai": { results: [{ title: "E", url: "https://e.test", text: "exa says" }] },
      "api.firecrawl.dev": { data: { web: [{ title: "F", url: "https://f.test", description: "firecrawl says" }] } },
    };
    const sent: { host: string; headers: Headers; method: string; body: string }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      const host = new URL(url).host;
      sent.push({ host, headers: new Headers(init.headers), method: init.method ?? "GET", body: String(init.body ?? "") });
      return Response.json(replies[host]);
    }) as unknown as typeof fetch;
    const snippets = [];
    for (const service of Object.values(SEARCH_SERVICES)) snippets.push((await service.source("KEY", fakeFetch).search("q", 3)).results[0]!.snippet);
    expect(snippets).toEqual(["brave says", "tavily says", "exa says", "firecrawl says"]);
    expect(sent.map((s) => s.method)).toEqual(["GET", "POST", "POST", "POST"]);
    expect(sent[0]!.headers.get("x-subscription-token")).toBe("KEY");
    expect(sent[1]!.headers.get("authorization")).toBe("Bearer KEY");
    expect(sent[2]!.headers.get("x-api-key")).toBe("KEY");
    expect(JSON.parse(sent[3]!.body)).toEqual({ query: "q", limit: 3 });
  });

  test("a rejected key is explained", async () => {
    const fakeFetch = (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch;
    await expect(SEARCH_SERVICES.brave!.source("bad", fakeFetch).search("q", 3)).rejects.toThrow("Brave Search: it rejected the key. Save a new one with: keyser login search");
  });

  test("reads results out of the keyless search page, skipping paid placements", () => {
    const html = `<div class="results">
      <div class="result results_links results_links_deep web-result "><div class="links_main links_deep result__body">
        <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fbun.sh%2Fdocs%3Fa%3D1%26b%3D2&amp;rut=abc">Bun <b>Docs</b></a></h2>
        <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fbun.sh%2Fdocs">Bun is a fast <b>JavaScript</b> runtime &amp; toolkit.</a>
      </div></div>
      <div class="result results_links result--ad"><h2 class="result__title"><a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad_domain=x.test">Buy things</a></h2></div>
      <div class="result results_links web-result"><h2 class="result__title"><a rel="nofollow" class="result__a" href="https://example.org/plain">Plain link</a></h2></div>
    </div>`;
    expect(parseDuckDuckGo(html)).toEqual([
      { title: "Bun Docs", url: "https://bun.sh/docs?a=1&b=2", snippet: "Bun is a fast JavaScript runtime & toolkit." },
      { title: "Plain link", url: "https://example.org/plain", snippet: "" },
    ]);
  });

  test("Claude's own search returns its words and its sources, and a failed search is not read as a list", async () => {
    const requests: Record<string, unknown>[] = [];
    const client = {
      messages: {
        create: async (body: Record<string, unknown>) => {
          requests.push(body);
          return {
            stop_reason: "end_turn",
            content: [
              { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "q" } },
              { type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", title: "Page", url: "https://p.test", page_age: "2 days ago", encrypted_content: "x" }] },
              { type: "web_search_tool_result", tool_use_id: "s2", content: { type: "web_search_tool_result_error", error_code: "max_uses_exceeded" } },
              { type: "text", text: "- It shipped (https://p.test)" },
            ],
          };
        },
      },
    };
    const answer = await claudeSearch({ model: "claude-x", client: client as never }).search("q", 5);
    expect(answer).toEqual({ results: [{ title: "Page", url: "https://p.test", snippet: "(2 days ago)" }], summary: "- It shipped (https://p.test)" });
    expect(requests[0]!.model).toBe("claude-x");
    expect(requests[0]!.tools).toEqual([{ type: "web_search_20250305", name: "web_search", max_uses: 2 }]);
    expect(formatResults("q", "Claude web search", answer)).toContain("- It shipped (https://p.test)\n\nSources:\n1. Page");
  });
});

test("the prompt and every always-on tool definition stay inside the prefix budget", async () => {
  const { buildSystemPrompt } = await import("@agent-harness/core/prompt.ts");
  const { ALL_TOOLS } = await import("@agent-harness/core/tools/index.ts");
  const { shellTool } = await import("@agent-harness/core/tools/bash.ts");
  const { defaultShell } = await import("@agent-harness/core/shell.ts");
  const { JobManager, jobTool } = await import("../src/jobs.ts");
  const { askTool } = await import("../src/ask.ts");
  const { todoTool } = await import("../src/todo.ts");
  const { McpHub, mcpTools } = await import("../src/mcp/hub.ts");
  const { skillTool } = await import("../src/skills.ts");
  const { BrowserSession, browserTool } = await import("../src/browser/tool.ts");
  const { LspHub } = await import("../src/lsp/client.ts");
  const { lspTool } = await import("../src/lsp/tool.ts");
  const { taskTool } = await import("../src/task.ts");
  const jobs = new JobManager("unused");
  const skills = Array.from({ length: 5 }, (_, i) => ({ name: `skill-${i}`, description: "How this team does one kind of work, in a sentence", dir: "/s", body: "x" }));
  const registry = { ...ALL_TOOLS, bash: shellTool(defaultShell(), jobs), job: jobTool(jobs), web_search: webSearchTool([]), web_fetch: webFetchTool(), ask: askTool(async () => undefined), todo: todoTool(), browser: browserTool(new BrowserSession()), lsp: lspTool(new LspHub("unused")), task: taskTool(async () => ({ text: "", status: "done", turns: 0 })), skill: skillTool(skills), ...mcpTools(new McpHub({ github: { command: "x" }, tracker: { command: "y" } })) };
  const specs = Object.values(registry).map((t) => t.spec);
  const chars = buildSystemPrompt(profile(), "/work/project").length + JSON.stringify(specs).length;
  // About four characters to a token. The prefix is paid on every model call, so it is held to roughly 3,000 tokens.
  expect(chars / 4).toBeLessThan(3000);
  console.log(`prefix: about ${Math.round(chars / 4)} tokens`);
});
