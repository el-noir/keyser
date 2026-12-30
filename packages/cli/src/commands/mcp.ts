// `keyser mcp`: the MCP servers the agent may use, and `keyser skills`: the skills it can load.
import { isHttp, type McpServer } from "@agent-harness/tools/mcp/client.ts";
import { McpHub } from "@agent-harness/tools/mcp/hub.ts";
import { loadSkills } from "@agent-harness/tools/skills.ts";
import { isTrusted, loadMcpConfig, projectMcpFile, readMcpFile, skillDirs, trust, userMcpFile, writeMcpFile } from "../config/mcp.ts";
import { UsageError } from "../usage.ts";

const out = (line: string) => process.stdout.write(line + "\n");
const shown = (server: McpServer) => (isHttp(server) ? server.url : [server.command, ...(server.args ?? [])].join(" "));

const USE = `Use:
  keyser mcp list                               Show the servers and check that each one starts
  keyser mcp add <name> -- <command> [args]     Add a local server, such as: keyser mcp add files -- npx -y @modelcontextprotocol/server-filesystem .
  keyser mcp add <name> <url> [--header K:V]    Add a remote server
  keyser mcp remove <name>
  keyser mcp trust                              Allow the servers this project lists in .keyser/mcp.json
Add --project to add or remove in this project's file instead of your own.`;

export async function mcp(args: string[], version: string): Promise<number> {
  const cwd = process.cwd();
  // Everything after "--" belongs to the server's own command, a --project there included.
  const split = args.indexOf("--") > -1 ? args.indexOf("--") : args.length;
  const project = args.slice(0, split).includes("--project");
  const rest = [...args.slice(0, split).filter((a) => a !== "--project"), ...args.slice(split)];
  const [action, name] = rest;
  const file = project ? projectMcpFile(cwd) : userMcpFile();

  if (!action || action === "list") {
    const config = loadMcpConfig(cwd);
    for (const note of config.notes) process.stderr.write(`keyser: ${note}\n`);
    const names = Object.keys(config.servers);
    if (!names.length) {
      out(`No MCP servers yet. Add one with: keyser mcp add <name> -- <command>   (kept in ${userMcpFile()})`);
      return 0;
    }
    const hub = new McpHub(config.servers, { clientVersion: version, timeoutMs: 30_000 });
    const status = await hub.status();
    const tools = await hub.all();
    hub.close();
    names.forEach((n, i) => {
      out(`${status[i]}`);
      out(`  ${shown(config.servers[n]!)}   (from ${config.from[n]})`);
      const mine = tools.filter((t) => t.server === n).map((t) => t.tool.name);
      if (mine.length) out(`  ${mine.slice(0, 12).join(", ")}${mine.length > 12 ? `, and ${mine.length - 12} more` : ""}`);
    });
    return status.some((s) => s.includes("could not start")) ? 1 : 0;
  }

  if (action === "trust") {
    const path = projectMcpFile(cwd);
    const servers = readMcpFile(path).servers;
    if (!Object.keys(servers).length) throw new UsageError(`There are no servers to trust in ${path}.`);
    if (isTrusted(path)) {
      out(`${path} is already trusted.`);
      return 0;
    }
    trust(path);
    out(`Trusted ${path}. These will start with your sessions in this project:`);
    for (const [n, server] of Object.entries(servers)) out(`  ${n}: ${shown(server)}`);
    out("If the file changes, you are asked again.");
    return 0;
  }

  if (action === "add") {
    if (!name || !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(name)) throw new UsageError(`Give the server a short name of letters, digits and dashes.\n${USE}`);
    const dash = rest.indexOf("--");
    let server: McpServer;
    if (dash > -1) {
      const [command, ...commandArgs] = rest.slice(dash + 1);
      if (!command) throw new UsageError(`Put the command after "--".\n${USE}`);
      server = { command, args: commandArgs };
    } else {
      const url = rest[2];
      if (!url || !/^https?:\/\//.test(url)) throw new UsageError(`Give a command after "--", or an http address.\n${USE}`);
      const headers: Record<string, string> = {};
      for (let i = 3; i < rest.length; i++) {
        if (rest[i] !== "--header") throw new UsageError(`"${rest[i]}" is not understood.\n${USE}`);
        const pair = rest[++i] ?? "";
        const cut = pair.indexOf(":");
        if (cut < 1) throw new UsageError('A header is written as Name:value, such as --header "Authorization:Bearer ${MY_TOKEN}".');
        headers[pair.slice(0, cut).trim()] = pair.slice(cut + 1).trim();
      }
      server = { url, ...(Object.keys(headers).length ? { headers } : {}) };
    }
    const servers = readMcpFile(file).servers;
    const replaced = name in servers;
    writeMcpFile(file, { ...servers, [name]: server });
    if (project) trust(file);
    out(`${replaced ? "Replaced" : "Added"} ${name} in ${file}. Check it with: keyser mcp list`);
    return 0;
  }

  if (action === "remove") {
    const servers = readMcpFile(file).servers;
    if (!name || !(name in servers)) throw new UsageError(`There is no server "${name ?? ""}" in ${file}.${Object.keys(servers).length ? ` It has: ${Object.keys(servers).join(", ")}.` : ""}`);
    delete servers[name];
    writeMcpFile(file, servers);
    if (project && Object.keys(servers).length) trust(file);
    out(`Removed ${name} from ${file}.`);
    return 0;
  }
  throw new UsageError(USE);
}

export function skills(): number {
  const dirs = skillDirs(process.cwd());
  const found = loadSkills(dirs);
  if (!found.length) {
    out("No skills yet. A skill is a folder with a SKILL.md that starts with:\n\n---\nname: release-notes\ndescription: How we write release notes\n---\n\nPut it in one of:");
    for (const dir of [...dirs].reverse()) out(`  ${dir}`);
    return 0;
  }
  for (const skill of found) out(`${skill.name}: ${skill.description}\n  ${skill.dir}`);
  return 0;
}
