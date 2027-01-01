// A tiny language server for the tests. A line containing BUG is an error, one containing WARN a warning, and
// `def name` declares a symbol. With --pull it answers "what is wrong" on request; otherwise it reports in two
// rounds as real servers do, an empty one first. With --slow there is one round, after a while, and with --mute none.
// A text with CRASH in it ends the server.
const [pull, slow, mute] = ["--pull", "--slow", "--mute"].map((word) => process.argv.includes(word));
const docs = new Map<string, string>();
const send = (message: object) => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
  process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
};
const problems = (text: string) =>
  text.split("\n").flatMap((line, i) => {
    const bug = line.indexOf("BUG");
    const warn = line.indexOf("WARN");
    return [
      ...(bug >= 0 ? [{ range: { start: { line: i, character: bug }, end: { line: i, character: bug + 3 } }, severity: 1, source: "fake", message: "BUG is not\n  allowed here" }] : []),
      ...(warn >= 0 ? [{ range: { start: { line: i, character: warn }, end: { line: i, character: warn + 4 } }, severity: 2, source: "fake", message: "WARN looks odd" }] : []),
    ];
  });
const wordAt = (uri: string, pos: { line: number; character: number }) => {
  const line = (docs.get(uri) ?? "").split("\n")[pos.line] ?? "";
  const left = /[\w$]*$/.exec(line.slice(0, pos.character))![0];
  const right = /^[\w$]*/.exec(line.slice(pos.character))![0];
  return left + right;
};
const find = (pattern: (word: string) => RegExp, word: string) =>
  [...docs].flatMap(([uri, text]) => text.split("\n").flatMap((line, i) => {
    const m = pattern(word).exec(line);
    const at = m ? m.index + m[0].lastIndexOf(word) : -1;
    return m ? [{ uri, range: { start: { line: i, character: at }, end: { line: i, character: at + word.length } } }] : [];
  }));
const report = (uri: string) => {
  if (docs.get(uri)?.includes("CRASH")) process.exit(4);
  if (pull || mute) return;
  if (!slow) send({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics: [] } });
  setTimeout(() => send({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics: problems(docs.get(uri) ?? "") } }), slow ? 400 : 120);
};

let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const head = buffer.indexOf("\r\n\r\n");
    if (head < 0) return;
    const length = Number(/content-length: (\d+)/i.exec(buffer.subarray(0, head).toString())![1]);
    if (buffer.length < head + 4 + length) return;
    const message = JSON.parse(buffer.subarray(head + 4, head + 4 + length).toString()) as { id?: number; method?: string; params?: any };
    buffer = buffer.subarray(head + 4 + length);
    const { id, method, params } = message;
    const reply = (result: unknown) => send({ id, result });
    if (method === "initialize") reply({ capabilities: { textDocumentSync: 1, definitionProvider: true, referencesProvider: true, hoverProvider: true, documentSymbolProvider: true, workspaceSymbolProvider: true, ...(pull ? { diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } } : {}) } });
    // Real servers ask the client things too; the client must answer without being thrown.
    else if (method === "initialized") send({ id: "cfg1", method: "workspace/configuration", params: { items: [{ section: "fake" }] } });
    else if (method === "textDocument/didOpen") { docs.set(params.textDocument.uri, params.textDocument.text); report(params.textDocument.uri); }
    else if (method === "textDocument/didChange") { docs.set(params.textDocument.uri, params.contentChanges[0].text); report(params.textDocument.uri); }
    else if (method === "textDocument/didClose") docs.delete(params.textDocument.uri);
    else if (method === "textDocument/diagnostic") reply({ kind: "full", items: problems(docs.get(params.textDocument.uri) ?? "") });
    else if (method === "textDocument/definition") reply(find((w) => new RegExp(`\\bdef ${w}\\b`), wordAt(params.textDocument.uri, params.position)));
    else if (method === "textDocument/references") reply(find((w) => new RegExp(`\\b${w}\\b`), wordAt(params.textDocument.uri, params.position)));
    else if (method === "textDocument/hover") reply({ contents: { kind: "plaintext", value: `symbol ${wordAt(params.textDocument.uri, params.position)}` } });
    else if (method === "textDocument/documentSymbol") reply((docs.get(params.textDocument.uri) ?? "").split("\n").flatMap((line, i) => { const m = /^def (\w+)/.exec(line); return m ? [{ name: m[1], kind: 12, range: { start: { line: i, character: 0 }, end: { line: i, character: line.length } }, selectionRange: { start: { line: i, character: 4 }, end: { line: i, character: 4 + m[1]!.length } } }] : []; }));
    else if (method === "workspace/symbol") reply([...docs].flatMap(([uri, text]) => text.split("\n").flatMap((line, i) => { const m = /^def (\w+)/.exec(line); return m && m[1]!.includes(params.query) ? [{ name: m[1], kind: 12, location: { uri, range: { start: { line: i, character: 4 }, end: { line: i, character: 4 + m[1]!.length } } } }] : []; })));
    else if (id !== undefined && method) send({ id, error: { code: -32601, message: "not supported" } });
  }
});

export {};
