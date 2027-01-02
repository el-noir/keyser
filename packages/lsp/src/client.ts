// A small Language Server Protocol client: enough to open a file, hear what is wrong with it, and ask where a
// name is defined or used. It talks to the language servers already installed on the machine; none is downloaded.
import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnPlan, startHelper, type Watch } from "@agent-harness/mcp/client.ts";

export interface ServerSpec {
  /** A short name for messages, such as "TypeScript". */
  language: string;
  /** File endings it handles, with the language id the protocol wants for each. */
  ids: Record<string, string>;
  /** Programs to look for, first found wins, with their arguments. */
  commands: [string, ...string[]][];
  /** What to tell a user who has none of them. */
  install: string;
  /** Files at the top of a project that mean it uses this language. */
  markers?: string[];
}

export const SERVERS: ServerSpec[] = [
  {
    language: "TypeScript",
    ids: { ".ts": "typescript", ".tsx": "typescriptreact", ".mts": "typescript", ".cts": "typescript", ".js": "javascript", ".jsx": "javascriptreact", ".mjs": "javascript", ".cjs": "javascript" },
    // TypeScript 7 has its language server built into tsc; older versions need typescript-language-server beside them.
    commands: [["tsc", "--lsp", "--stdio"], ["tsgo", "--lsp", "--stdio"], ["typescript-language-server", "--stdio"]],
    install: "npm install -D typescript (version 7 or later), or for older versions: npm install -g typescript-language-server",
    markers: ["tsconfig.json", "jsconfig.json", "package.json"],
  },
  {
    language: "Python",
    ids: { ".py": "python", ".pyi": "python" },
    commands: [["basedpyright-langserver", "--stdio"], ["pyright-langserver", "--stdio"], ["pylsp"]],
    install: "npm install -g pyright",
    markers: ["pyproject.toml", "setup.py", "requirements.txt"],
  },
  { language: "Go", ids: { ".go": "go" }, commands: [["gopls"]], install: "go install golang.org/x/tools/gopls@latest", markers: ["go.mod"] },
  { language: "Rust", ids: { ".rs": "rust" }, commands: [["rust-analyzer"]], install: "rustup component add rust-analyzer", markers: ["Cargo.toml"] },
  { language: "C and C++", ids: { ".c": "c", ".h": "c", ".cc": "cpp", ".cpp": "cpp", ".cxx": "cpp", ".hpp": "cpp" }, commands: [["clangd"]], install: "install clangd from your system's packages", markers: ["compile_commands.json", "CMakeLists.txt"] },
];

export const specFor = (path: string, specs: ServerSpec[] = SERVERS): ServerSpec | undefined => specs.find((s) => extname(path).toLowerCase() in s.ids);

type Env = Record<string, string | undefined>;

/** Whether the project uses the spec's language: a marker file at the top, or a source file there or in src/. */
export function usedIn(spec: ServerSpec, root: string): boolean {
  if ((spec.markers ?? []).some((name) => existsSync(join(root, name)))) return true;
  for (const dir of [root, join(root, "src")]) {
    try {
      if (readdirSync(dir).slice(0, 500).some((name) => extname(name).toLowerCase() in spec.ids)) return true;
    } catch {
      // No such folder.
    }
  }
  return false;
}

/** The major version of the TypeScript a `tsc` program belongs to, read from the package beside it. */
function tscMajor(tsc: string): number {
  const beside = (from: string) => [join(dirname(from), "..", "package.json"), join(dirname(from), "node_modules", "typescript", "package.json"), join(dirname(from), "..", "typescript", "package.json")];
  let real = tsc;
  try {
    real = realpathSync(tsc);
  } catch {
    // Not a link; the path itself is the place to look.
  }
  for (const file of [...beside(real), ...beside(tsc)]) {
    try {
      const pkg = JSON.parse(readFileSync(file, "utf8")) as { name?: string; version?: string };
      if (pkg.name === "typescript" && pkg.version) return Number(pkg.version.split(".")[0]);
    } catch {
      // Not there; try the next place.
    }
  }
  return 0;
}

/** The first of the spec's programs that exists, looking in the project's own node_modules before the PATH. */
export function findServer(spec: ServerSpec, root: string, env: Env = process.env): string[] | undefined {
  const PATH = [join(root, "node_modules", ".bin"), env.PATH ?? env.Path ?? ""].join(delimiter);
  for (const [program, ...args] of spec.commands) {
    const found = Bun.which(program, { PATH });
    // A tsc older than 7 is only a compiler.
    if (found && (program !== "tsc" || tscMajor(found) >= 7)) return [found, ...args];
  }
  return undefined;
}

export interface Diagnostic {
  line: number;
  column: number;
  /** 1 error, 2 warning, 3 information, 4 hint. */
  severity: number;
  message: string;
  source?: string;
}

export interface Location {
  path: string;
  line: number;
  column: number;
}

export class LspError extends Error {}

type Json = Record<string, unknown>;
interface Position { line: number; character: number }
interface Range { start: Position; end: Position }

interface RawDiagnostic { range: Range; severity?: number; message: string; source?: string }
const plain = (d: RawDiagnostic): Diagnostic => ({ line: d.range.start.line + 1, column: d.range.start.character + 1, severity: d.severity ?? 1, message: d.message, ...(d.source ? { source: d.source } : {}) });

/** Windows servers may spell the drive letter in the other case, so reports are matched to files without regard to case there. */
const keyOf = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);

/** What tells a changed file from the one it was, without reading it. Empty for one that is gone, or is no file any more. */
const stampOf = (path: string) => {
  try {
    const info = statSync(path);
    return info.isFile() ? `${info.mtimeMs} ${info.size} ${info.ino}` : "";
  } catch {
    return "";
  }
};

const toPath = (uri: string) => {
  try {
    return fileURLToPath(uri);
  } catch {
    return uri;
  }
};

/** One running language server for one project. */
export class LspClient {
  private child: ChildProcess;
  private end: () => void;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private dead: string | undefined;
  private errors = "";
  /** Open files: the version last sent, the text it had, and the time and size of the file then. */
  private open = new Map<string, { version: number; text: string; stamp: string }>();
  private diagnostics = new Map<string, Diagnostic[]>();
  private waiters = new Map<string, Set<() => void>>();
  private ready: Promise<void>;
  /** True once the server has answered at all. */
  answered = false;
  /** An edit has waited for the first answer in vain. The next ones do not wait again. */
  private late = false;
  /** A whole wait went by and the server has not reported on any file so far. It may never, or still be loading the project. */
  mute = false;
  private reported = false;
  /** True when the server answers "what is wrong with this file" on request, instead of reporting in its own time. */
  private pulls = false;

  constructor(argv: string[], private root: string, env: Env = process.env, wrap?: (argv: string[]) => string[], watch?: Watch) {
    // Inside a sandbox the wrapper is the program; it is a real executable, so it starts as it is.
    const plan = wrap ? { file: wrap(argv)[0]!, args: wrap(argv).slice(1), shell: false } : spawnPlan(argv[0]!, argv.slice(1));
    ({ child: this.child, end: this.end } = startHelper(plan, { cwd: root, env: env as NodeJS.ProcessEnv }, watch));
    this.child.stdout!.on("data", (chunk: Buffer) => this.read(chunk));
    this.child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { this.errors = (this.errors + chunk).slice(-1500); });
    this.child.stdin!.on("error", () => {});
    this.child.on("error", (err) => this.fail(err.message));
    this.child.on("exit", (code) => this.fail(`the language server stopped (exit code ${code})${this.errors.trim() ? `: ${this.errors.trim().split("\n").slice(-2).join(" ")}` : ""}`));
    this.ready = this.request("initialize", {
      processId: process.pid,
      rootUri: pathToFileURL(root).href,
      workspaceFolders: [{ uri: pathToFileURL(root).href, name: "project" }],
      capabilities: {
        textDocument: {
          synchronization: { didSave: true },
          publishDiagnostics: { relatedInformation: false },
          diagnostic: { dynamicRegistration: false },
          definition: { linkSupport: false },
          references: {},
          hover: { contentFormat: ["plaintext", "markdown"] },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        },
        workspace: { workspaceFolders: true, configuration: true, symbol: {} },
      },
    }, 60_000).then((result) => {
      this.answered = true;
      this.pulls = Boolean((result as { capabilities?: { diagnosticProvider?: unknown } } | null)?.capabilities?.diagnosticProvider);
      this.notify("initialized", {});
    });
    // One that does not even answer this is of no use. Ended, it can be started anew.
    this.ready.catch(() => this.close());
  }

  private fail(why: string): void {
    if (this.dead) return;
    this.dead = why;
    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(new LspError(why));
    }
    this.pending.clear();
    for (const set of this.waiters.values()) for (const wake of set) wake();
  }

  get alive(): boolean {
    return !this.dead;
  }

  private write(message: Json): void {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }), "utf8");
    this.child.stdin!.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]));
  }

  private read(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const length = Number(/content-length:\s*(\d+)/i.exec(this.buffer.subarray(0, headerEnd).toString("ascii"))?.[1]);
      if (!Number.isFinite(length)) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      if (this.buffer.length < headerEnd + 4 + length) return;
      const body = this.buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString("utf8");
      this.buffer = this.buffer.subarray(headerEnd + 4 + length);
      try {
        this.handle(JSON.parse(body) as Json);
      } catch {
        // Not a message; skip it.
      }
    }
  }

  private handle(message: Json): void {
    if (typeof message.id === "number" && !("method" in message)) {
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      clearTimeout(waiting.timer);
      const error = message.error as { message?: string } | undefined;
      if (error) waiting.reject(new LspError(error.message ?? "the language server refused the request"));
      else waiting.resolve(message.result);
      return;
    }
    if (message.method === "textDocument/publishDiagnostics") {
      const params = message.params as { uri: string; diagnostics: RawDiagnostic[] };
      const path = keyOf(toPath(params.uri));
      this.reported = true;
      this.mute = false;
      this.diagnostics.set(path, params.diagnostics.map(plain));
      for (const wake of this.waiters.get(path) ?? []) wake();
      return;
    }
    // Requests from the server. It gets the plainest true answer, so it never waits on this client.
    if (message.id !== undefined && typeof message.method === "string") {
      const params = message.params as { items?: unknown[] } | undefined;
      const result = message.method === "workspace/configuration" ? (params?.items ?? []).map(() => null) : message.method === "workspace/workspaceFolders" ? [{ uri: pathToFileURL(this.root).href, name: "project" }] : null;
      this.write({ id: message.id, result });
    }
  }

  private request(method: string, params: Json, timeoutMs = 20_000): Promise<unknown> {
    if (this.dead) return Promise.reject(new LspError(this.dead));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new LspError(`the language server did not answer ${method} within ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ id, method, params });
    });
  }

  private notify(method: string, params: Json): void {
    if (!this.dead) this.write({ method, params });
  }

  /** Tells the server the file's current text, and says what was news to it: this file, only others, or nothing. */
  private async sync(path: string, languageId: string): Promise<"this" | "others" | "nothing"> {
    await this.ready;
    // For an open file the server goes by what it was told, so it is told what commands did to the others as well.
    let others = false;
    for (const other of this.open.keys()) if (other !== path) others = this.update(other) || others;
    if (this.open.has(path)) return this.update(path) ? "this" : others ? "others" : "nothing";
    const stamp = stampOf(path);
    const text = readFileSync(path, "utf8");
    this.open.set(path, { version: 1, text, stamp });
    this.notify("textDocument/didOpen", { textDocument: { uri: pathToFileURL(path).href, languageId, version: 1, text } });
    return "this";
  }

  /** Sends an open file's text again if it is another one now, and closes a file that is gone. */
  private update(path: string): boolean {
    const known = this.open.get(path)!;
    let stamp = stampOf(path);
    if (known.stamp === stamp) return false;
    const uri = pathToFileURL(path).href;
    let text = "";
    try {
      if (stamp) text = readFileSync(path, "utf8");
    } catch {
      stamp = ""; // One that may not be read any more is as good as gone.
    }
    if (!stamp) {
      this.open.delete(path);
      this.diagnostics.delete(keyOf(path));
      this.notify("textDocument/didClose", { textDocument: { uri } });
      return true;
    }
    known.stamp = stamp;
    if (known.text === text) return false;
    // What was wrong with the text before says nothing about this one.
    this.diagnostics.delete(keyOf(path));
    known.version++;
    known.text = text;
    this.notify("textDocument/didChange", { textDocument: { uri, version: known.version }, contentChanges: [{ text }] });
    this.notify("textDocument/didSave", { textDocument: { uri } });
    return true;
  }

  /**
   * What the server finds wrong with the file as it is on disk now. Servers report in their own time, often in two
   * rounds, so this waits for a report and then for a short quiet spell. Returns undefined if none came in time.
   */
  async check(path: string, languageId: string, waitMs = 8000, quietMs = 500): Promise<Diagnostic[] | undefined> {
    if (this.late && !this.answered) return undefined;
    const key = keyOf(path);
    const deadline = Date.now() + waitMs;
    let reports = 0;
    let wakeUp: (() => void) | undefined;
    const onReport = () => { reports++; wakeUp?.(); };
    const set = this.waiters.get(key) ?? new Set();
    this.waiters.set(key, set);
    set.add(onReport);
    try {
      let timer: ReturnType<typeof setTimeout>;
      const news = await Promise.race([this.sync(path, languageId), new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), waitMs)))]).finally(() => clearTimeout(timer));
      if (news === undefined) {
        this.late = true;
        return undefined;
      }
      if (this.pulls) {
        const report = (await this.request("textDocument/diagnostic", { textDocument: { uri: pathToFileURL(path).href } }, waitMs)) as { kind?: string; items?: RawDiagnostic[] } | null;
        if (report?.kind !== "unchanged") this.diagnostics.set(key, (report?.items ?? []).map(plain));
        return this.diagnostics.get(key) ?? [];
      }
      const saved = news === "this" ? undefined : this.diagnostics.get(key);
      if (saved && news === "nothing") return saved;
      const pause = (ms: number) => new Promise<void>((resolve) => {
        const timer = setTimeout(() => { wakeUp = undefined; resolve(); }, Math.max(0, ms));
        wakeUp = () => { clearTimeout(timer); wakeUp = undefined; resolve(); };
      });
      // Another file's change may have mended or broken this one. A server that sees no difference need not say so.
      const most = saved ? Math.min(deadline, Date.now() + 2 * quietMs) : deadline;
      while (!reports && !this.dead && Date.now() < most) await pause(most - Date.now());
      if (!reports && !this.dead && !saved) this.mute = !this.reported;
      if (!reports) return this.dead ? undefined : saved;
      // Keep listening until nothing new has come for a moment.
      for (let seen = -1; seen !== reports && Date.now() < deadline; ) {
        seen = reports;
        await pause(Math.min(quietMs, deadline - Date.now()));
      }
      return this.dead ? undefined : this.diagnostics.get(key);
    } finally {
      set.delete(onReport);
    }
  }

  private locations(result: unknown): Location[] {
    const list = Array.isArray(result) ? result : result ? [result] : [];
    return list.flatMap((item: { uri?: string; range?: Range; targetUri?: string; targetSelectionRange?: Range }) => {
      const uri = item.uri ?? item.targetUri;
      const range = item.range ?? item.targetSelectionRange;
      return uri && range ? [{ path: toPath(uri), line: range.start.line + 1, column: range.start.character + 1 }] : [];
    });
  }

  private at(path: string, line: number, column: number): Json {
    return { textDocument: { uri: pathToFileURL(path).href }, position: { line: line - 1, character: column - 1 } };
  }

  async definition(path: string, languageId: string, line: number, column: number): Promise<Location[]> {
    await this.sync(path, languageId);
    return this.locations(await this.request("textDocument/definition", this.at(path, line, column)));
  }

  async references(path: string, languageId: string, line: number, column: number): Promise<Location[]> {
    await this.sync(path, languageId);
    return this.locations(await this.request("textDocument/references", { ...this.at(path, line, column), context: { includeDeclaration: true } }, 60_000));
  }

  async hover(path: string, languageId: string, line: number, column: number): Promise<string> {
    await this.sync(path, languageId);
    const result = (await this.request("textDocument/hover", this.at(path, line, column))) as { contents?: unknown } | null;
    const flat = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map(flat).join("\n") : c && typeof c === "object" ? String((c as { value?: unknown }).value ?? "") : "");
    return flat(result?.contents).trim();
  }

  /** The functions, classes and other named things in a file, as an outline. */
  async symbols(path: string, languageId: string): Promise<{ name: string; kind: number; line: number; depth: number }[]> {
    await this.sync(path, languageId);
    const result = (await this.request("textDocument/documentSymbol", { textDocument: { uri: pathToFileURL(path).href } })) as Json[] | null;
    const out: { name: string; kind: number; line: number; depth: number }[] = [];
    const walk = (items: Json[], depth: number) => {
      for (const item of items) {
        const range = (item.selectionRange ?? item.range ?? (item.location as Json | undefined)?.range) as Range | undefined;
        out.push({ name: String(item.name), kind: Number(item.kind), line: (range?.start.line ?? 0) + 1, depth });
        if (Array.isArray(item.children)) walk(item.children as Json[], depth + 1);
      }
    };
    walk(result ?? [], 0);
    return out;
  }

  /** Named things across the project whose name matches the query. */
  async workspaceSymbols(query: string): Promise<(Location & { name: string; kind: number })[]> {
    await this.ready;
    const result = (await this.request("workspace/symbol", { query }, 60_000)) as { name: string; kind: number; location?: { uri: string; range?: Range } }[] | null;
    return (result ?? []).flatMap((s) => (s.location?.uri ? [{ name: s.name, kind: s.kind, path: toPath(s.location.uri), line: (s.location.range?.start.line ?? 0) + 1, column: (s.location.range?.start.character ?? 0) + 1 }] : []));
  }

  close(): void {
    this.fail("closed");
    this.end();
  }
}

export interface LspHubOptions {
  specs?: ServerSpec[];
  env?: Env;
  /** Puts the server's command inside the command sandbox, where there is one. */
  wrap?: (argv: string[]) => string[];
  /**
   * Asked once before the first server starts. A language server loads code from the project, so where nothing
   * confines it the user decides. Absent means yes.
   */
  allow?: (language: string) => Promise<boolean>;
  watch?: Watch;
}

/** The project's language servers, each started the first time one of its files is touched. */
export class LspHub {
  private clients = new Map<ServerSpec, LspClient>();
  private specs: ServerSpec[];
  private env: Env;
  private allowed: Promise<boolean> | undefined;
  private silent = new Set<ServerSpec>();

  constructor(private root: string, private options: LspHubOptions = {}) {
    this.specs = options.specs ?? SERVERS;
    this.env = options.env ?? process.env;
  }

  private start(spec: ServerSpec, argv: string[]): LspClient {
    const client = new LspClient(argv, this.root, this.env, this.options.wrap, this.options.watch);
    this.clients.set(spec, client);
    return client;
  }

  /** Like `for`, after the user's yes where one is needed. Undefined when they said no. */
  async open(path: string): Promise<ReturnType<LspHub["for"]>> {
    const spec = specFor(path, this.specs);
    if (!spec || !existsSync(path)) return undefined;
    if (!this.clients.get(spec)?.alive && findServer(spec, this.root, this.env)) {
      this.allowed ??= this.options.allow ? this.options.allow(spec.language).catch(() => false) : Promise.resolve(true);
      if (!(await this.allowed)) return undefined;
    }
    return this.for(path);
  }

  /** The languages this project uses that have a server installed. */
  available(): string[] {
    return this.specs.filter((s) => usedIn(s, this.root) && findServer(s, this.root, this.env)).map((s) => s.language);
  }

  /** The server for a file, with the file's language id. Undefined when the file type has none, `missing` when none is installed. */
  for(path: string): { client: LspClient; languageId: string } | { missing: ServerSpec } | undefined {
    const spec = specFor(path, this.specs);
    if (!spec || !existsSync(path)) return undefined;
    let client = this.clients.get(spec);
    if (!client?.alive) {
      const argv = findServer(spec, this.root, this.env);
      if (!argv) return { missing: spec };
      // One that never said a word, twice, will not do so the third time either, and every try costs time.
      if (client && !client.answered && this.silent.has(spec)) return undefined;
      if (client && !client.answered) this.silent.add(spec);
      client = this.start(spec, argv);
    }
    return { client, languageId: spec.ids[extname(path).toLowerCase()]! };
  }

  /** Whether any known server is for this kind of file, installed or not. */
  handles(path: string): boolean {
    return specFor(path, this.specs) !== undefined;
  }

  /** The servers that are running now, for questions about the whole project. */
  running(): LspClient[] {
    return [...this.clients.values()].filter((c) => c.alive);
  }

  close(): void {
    for (const client of this.clients.values()) client.close();
    this.clients.clear();
  }
}
