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
}

export async function standIn() {
  const moves: Move[] = [];
  const keys = new Set(["good-key"]);
  let offered = ["small", "large"];
  const answer = (res: ServerResponse, move: Move, nth: number) => {
    const line = (value: unknown) => res.write(`data: ${JSON.stringify(value)}\n\n`);
    const { say, tool } = move;
    if (say) for (const piece of say.match(/.{1,24}/gs) ?? []) line({ choices: [{ delta: { content: piece } }] });
    if (tool) line({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${nth}`, function: { name: tool.name, arguments: JSON.stringify(tool.input) } }] } }] });
    line({ choices: [{ delta: {}, finish_reason: tool ? "tool_calls" : "stop" }] });
    line({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 40 } });
    res.end();
  };
  let nth = 0;
  const server = createServer((req, res) => {
    const key = req.headers.authorization?.replace("Bearer ", "");
    if (key && !keys.has(key)) return void res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "Incorrect API key provided." } }));
    if (req.method === "GET") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: offered.map((id) => ({ id })) }));
    req.resume().on("end", () => {
      const move = moves.shift() ?? { say: "ok" };
      setTimeout(() => {
        if (res.destroyed) return;
        if (move.fail) return void res.writeHead(move.fail, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "The model is overloaded." } }));
        res.writeHead(200, { "content-type": "text/event-stream" });
        answer(res, move, ++nth);
      }, move.wait ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    /** Adds to what the model will do, in order. */
    will: (...next: Move[]) => void moves.push(...next),
    left: () => moves.length,
    /** The models it lists from now on. */
    offers: (...models: string[]) => void (offered = models),
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
