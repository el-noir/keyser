// A tiny MCP server over stdin/stdout for the tests: two pages of tools, one that fails, one that returns a picture.
import { appendFileSync } from "node:fs";

const send = (message: unknown) => process.stdout.write(JSON.stringify(message) + "\n");
const tools = [
  { name: "create_issue", description: "Create an issue in the tracker", inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } },
  { name: "list_issues", description: "List open issues", inputSchema: { type: "object" } },
  { name: "logo", description: "Returns the project logo as a picture", inputSchema: { type: "object" } },
  { name: "whoami", description: "Says which token the server was started with", inputSchema: { type: "object" } },
];
// The ways in which a server misbehaves, for the tests that ask for them.
if (process.env.TROUBLE) tools.push(...["crash", "grow", "svg"].map((name) => ({ name, description: name, inputSchema: { type: "object" } })));
if (process.env.TROUBLE === "deaf") process.on("SIGTERM", () => {});
if (process.env.TROUBLE === "deaf") setInterval(() => {}, 1000);
if (process.env.STARTS) appendFileSync(process.env.STARTS, `${process.pid}\n`);
// A program of its own that the server leaves behind, as browsers and databases are.
if (process.env.STARTS && process.env.HELPER) appendFileSync(process.env.STARTS, `${Bun.spawn(["sleep", "600"], { stdio: ["ignore", "ignore", "ignore"] }).pid}\n`);
const delay = Number(process.env.SLOW ?? 0);
let buffer = "";
process.stdin.setEncoding("utf8").on("data", async (chunk: string) => {
  buffer += chunk;
  for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    if (!line.trim()) continue;
    const { id, method, params } = JSON.parse(line) as { id?: number; method: string; params?: { name?: string; arguments?: Record<string, unknown>; cursor?: string; protocolVersion?: string } };
    if (id === undefined) continue;
    if (method === "initialize") await Bun.sleep(delay), send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake-tracker", version: "1" } } });
    else if (method === "tools/list") send({ jsonrpc: "2.0", id, result: params?.cursor ? { tools: tools.slice(2) } : { tools: tools.slice(0, 2), nextCursor: "page2" } });
    else if (method === "tools/call") {
      const name = params?.name;
      if (name === "create_issue") send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `Created issue 7: ${String(params?.arguments?.title)}` }] } });
      else if (name === "list_issues") send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "the tracker is down" }], isError: true } });
      else if (name === "logo") send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "The logo." }, { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }] } });
      else if (name === "crash") process.exit(3);
      else if (name === "svg") send({ jsonrpc: "2.0", id, result: { content: [{ type: "image", data: "PHN2Zz4=", mimeType: "image/svg+xml" }] } });
      else if (name === "grow") {
        tools.push({ name: "grown", description: "Was not there at first", inputSchema: { type: "object" } });
        send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
        send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "grew" }] } });
      } else if (name === "grown") send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "new" }] } });
      else if (name === "whoami") send({ jsonrpc: "2.0", id, result: { content: [], structuredContent: { token: process.env.TRACKER_TOKEN ?? null, arg: process.argv[2] ?? null } } });
      else send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${name}` } });
    } else send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  }
});
