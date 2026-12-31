// A stand-in for a model provider, so the tests can run keyser the way a person does with no key and no network.
// It speaks the OpenAI chat API. What it "decides" is written in the task itself:
//
//   [[tool {"name":"read","input":{"path":"a.txt"}}]]   call this tool, one per turn, in the order written
//   [[say Fixed it.]]                                    the final reply, once every tool call has had its result
//
// A task that hands work to other agents carries their scripts too, written with {{ }} in place of [[ ]]: the
// stand-in follows the square ones where there are any, and the curly ones otherwise, so each agent sees its own.
//
// With no directive it answers "ok". Every request is kept, so a test can look at exactly what keyser sent.
interface Message {
  role: string;
  content?: unknown;
  tool_calls?: unknown[];
}
export interface Request {
  model: string;
  messages: Message[];
  tools?: { function: { name: string; description: string } }[];
}

const data = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;
const textOf = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => (p as { text?: string }).text ?? "").join("") : "");

/** Something going wrong at the provider: an error reply, a connection cut before any answer, or an answer that never comes. */
export type Fault = { status: number; body?: string; headers?: Record<string, string> } | "drop" | { hangMs: number };

export function standin(models = ["small", "large"]) {
  const requests: Request[] = [];
  const control: { fault?: (request: Request, nth: number) => Fault | undefined } = {};
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      if (req.method === "GET") return Response.json({ data: models.map((id) => ({ id })) });
      const body = (await req.json()) as Request;
      requests.push(body);
      const fault = control.fault?.(body, requests.length);
      if (fault === "drop") return new Response(new ReadableStream({ start: (c) => c.error(new Error("connection lost")) }), { headers: { "content-type": "text/event-stream" } });
      if (fault && "hangMs" in fault) await Bun.sleep(fault.hangMs);
      else if (fault) return new Response(fault.body ?? "the provider is having a bad night", { status: fault.status, headers: fault.headers });
      // The script is the last message a person wrote that carries directives; a note keyser adds on its own has none.
      const own = (text: string) => (/\[\[(tool|say) /.test(text) ? text : text.replace(/\{\{(tool|say) /g, "[[$1 ").replace(/\}\}(?!\})/g, "]]"));
      const scripted = body.messages.map((m, i) => ({ m, i })).filter(({ m }) => m.role === "user" && /\[\[(tool|say) /.test(own(textOf(m.content)))).at(-1);
      const script = scripted ? own(textOf(scripted.m.content)) : "";
      const calls = [...script.matchAll(/\[\[tool (\{.*?\})\]\]/gs)].map((m) => JSON.parse(m[1]!) as { name: string; input: unknown });
      const done = scripted ? body.messages.slice(scripted.i).filter((m) => m.role === "tool").length : 0;
      const next = calls[done];
      const usage = { prompt_tokens: 1000, completion_tokens: 20 };
      const reply = next
        ? [
            data({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${requests.length}`, function: { name: next.name, arguments: JSON.stringify(next.input) } }] } }] }),
            data({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
            data({ choices: [], usage }),
          ]
        : [data({ choices: [{ delta: { content: /\[\[say (.*?)\]\]/s.exec(script)?.[1] ?? "ok" }, finish_reason: "stop" }] }), data({ choices: [], usage })];
      return new Response(reply.join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    /** Set `control.fault` to make chosen requests fail. It is asked about every request, with its place in the count. */
    control,
    /** What the tools handed back to the model, in order, as of the last request. */
    toolResults: () => (requests.at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => textOf(m.content)),
    stop: () => server.stop(true),
  };
}

/** The same for an agent that another agent starts: its script travels inside the first one's, in curly brackets. */
export const inner = (words: string, steps: ({ name: string; input: unknown } | string)[]) =>
  `${words}\n${steps.map((s) => (typeof s === "string" ? `{{say ${s}}}` : `{{tool ${JSON.stringify(s)}}}`)).join("\n")}`;

/** Writes a task for the stand-in: the words a person would type, then what the model should do about it. */
export const task = (words: string, steps: ({ name: string; input: unknown } | string)[]) =>
  `${words}\n${steps.map((s) => (typeof s === "string" ? `[[say ${s}]]` : `[[tool ${JSON.stringify(s)}]]`)).join("\n")}`;
