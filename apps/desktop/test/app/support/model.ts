// A stand-in for a model provider that speaks the OpenAI chat API. A test lists what the model should do, one entry per
// request, so no test needs a key or reaches a real provider.
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface Move {
  say?: string;
  tool?: { name: string; input: unknown };
  /** Keeps the app waiting this long before the answer. */
  wait?: number;
  /** Refuses the request with this HTTP status instead of answering. */
  fail?: number;
  /** What it says with that refusal. */
  why?: string;
  /** Waits this long between the pieces of what it says, as a model that writes slowly does. */
  pace?: number;
  /** How long the model says the conversation has become. */
  tokens?: number;
}

export async function standIn() {
  const moves: Move[] = [];
  const keys = new Set(["good-key"]);
  let offered = ["small", "large"];
  /** Moves kept for the conversations that hold some words, so chats working at the same time each get their own. */
  const told = new Map<string, Move[]>();
  /** Conversations that go on for as long as a function has something for them to do. */
  const scripts = new Map<string, (nth: number, body: string) => Move | undefined>();
  const turns = new Map<string, number>();
  const answer = async (res: ServerResponse, move: Move, nth: number) => {
    const line = (value: unknown) => res.write(`data: ${JSON.stringify(value)}\n\n`);
    const { say, tool } = move;
    if (say) for (const piece of say.match(/.{1,24}/gs) ?? []) {
      line({ choices: [{ delta: { content: piece } }] });
      if (move.pace) await new Promise((resolve) => setTimeout(resolve, move.pace));
      if (res.destroyed) return;
    }
    if (tool) line({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${nth}`, function: { name: tool.name, arguments: JSON.stringify(tool.input) } }] } }] });
    line({ choices: [{ delta: {}, finish_reason: tool ? "tool_calls" : "stop" }] });
    line({ choices: [], usage: { prompt_tokens: move.tokens ?? 1000, completion_tokens: 40 } });
    res.end();
  };
  let nth = 0;
  const asked: string[] = [];
  const server = createServer((req, res) => {
    const key = req.headers.authorization?.replace("Bearer ", "");
    if (key && !keys.has(key)) return void res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "Incorrect API key provided." } }));
    if (req.method === "GET") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: offered.map((id) => ({ id })) }));
    let body = "";
    req.setEncoding("utf8").on("data", (chunk: string) => (body += chunk)).on("end", () => {
      const script = [...scripts].findLast(([words]) => body.includes(words));
      // Kept for a test to read, but not for a conversation of thousands of requests, which would fill the memory.
      if (!script) asked.push(body);
      const own = [...told].find(([words, left]) => left.length && body.includes(words))?.[1];
      const nthOf = script && (turns.get(script[0]) ?? 0) + 1;
      if (script) turns.set(script[0], nthOf!);
      const move = (script && script[1](nthOf!, body)) ?? (own ?? moves).shift() ?? { say: "ok" };
      setTimeout(() => {
        if (res.destroyed) return;
        if (move.fail) return void res.writeHead(move.fail, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: move.why ?? "The model is overloaded." } }));
        res.writeHead(200, { "content-type": "text/event-stream" });
        void answer(res, move, ++nth);
      }, move.wait ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    /** Adds to what the model will do, in order. */
    will: (...next: Move[]) => void moves.push(...next),
    /** What the model will do in the conversation that holds these words, whatever else is going on. */
    when: (words: string, ...next: Move[]) => void told.set(words, [...(told.get(words) ?? []), ...next]),
    /** What the model does in the conversation that holds these words, asked again for every request in it. */
    always: (words: string, script: (nth: number, body: string) => Move | undefined) => void scripts.set(words, script),
    left: () => moves.length,
    /** The models it lists from now on. */
    offers: (...models: string[]) => void (offered = models),
    /** Every request so far, as it was sent. */
    asked: () => asked,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
