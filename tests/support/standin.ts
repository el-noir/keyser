// A stand-in for a model provider, so the tests can run keyser the way a person does with no key and no network.
// It speaks the OpenAI chat API, and Anthropic's at /v1/messages. What it "decides" is written in the task itself:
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
const event = (type: string, obj: Record<string, unknown> = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`;
const textOf = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => (p as { text?: string }).text ?? "").join("") : "");

/**
 * Something going wrong at the provider: an error reply, a connection cut before any answer, an answer that never
 * comes, an answer with nothing in it, or a stream that goes wrong once `after` of its events have been sent. Then
 * `send` goes out as it stands, and the connection is cut, falls silent, is closed in good order, or carries on.
 */
export type Fault = { status: number; body?: string; headers?: Record<string, string> } | "drop" | { hangMs: number } | "empty" | { after: number; send?: string; then: "cut" | "silence" | "close" | "go on" };

/** A request in Anthropic's form, as the same list of messages the other form has, so one script serves both. */
function fromAnthropic(body: Request & { system?: unknown }): Request {
  const messages = body.messages.flatMap((m): Message[] => {
    const blocks = Array.isArray(m.content) ? (m.content as { type: string; text?: string; content?: unknown }[]) : [{ type: "text", text: textOf(m.content) }];
    if (m.role === "assistant") return [{ role: "assistant", content: textOf(blocks), tool_calls: blocks.filter((b) => b.type === "tool_use") }];
    return blocks.flatMap((b): Message[] => (b.type === "tool_result" ? [{ role: "tool", content: textOf(b.content) }] : b.text !== undefined ? [{ role: "user", content: b.text }] : []));
  });
  return { ...body, messages: [{ role: "system", content: textOf(body.system) }, ...messages] };
}

type Move = { say: string } | { name: string; input: unknown } | undefined;

function openAiReply(move: Move, id: string, pieces: string[]): string[] {
  const usage = { prompt_tokens: 1000, completion_tokens: 20 };
  const body = !move
    ? [data({ choices: [{ delta: { content: "" }, finish_reason: "stop" }] })]
    : "name" in move
      ? [data({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name: move.name, arguments: JSON.stringify(move.input) } }] } }] }), data({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })]
      : pieces.map((text, i) => data({ choices: [{ delta: { content: text }, ...(i === pieces.length - 1 ? { finish_reason: "stop" } : {}) }] }));
  return [...body, data({ choices: [], usage })];
}

function anthropicReply(move: Move, id: string, pieces: string[]): string[] {
  const block = (content_block: unknown, deltas: unknown[]) => [event("content_block_start", { index: 0, content_block }), ...deltas.map((delta) => event("content_block_delta", { index: 0, delta })), event("content_block_stop", { index: 0 })];
  return [
    event("message_start", { message: { id: `msg_${id}`, type: "message", role: "assistant", model: "stand-in", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1 } } }),
    ...(!move ? [] : "name" in move
      ? block({ type: "tool_use", id, name: move.name, input: {} }, [{ type: "input_json_delta", partial_json: JSON.stringify(move.input) }])
      : block({ type: "text", text: "" }, pieces.map((text) => ({ type: "text_delta", text })))),
    event("message_delta", { delta: { stop_reason: move && "name" in move ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 20 } }),
    event("message_stop"),
  ];
}

export function standin(models = ["small", "large"]) {
  const requests: Request[] = [];
  const control: { fault?: (request: Request, nth: number) => Fault | undefined } = {};
  const server = Bun.serve({
    port: 0,
    // Silence is one of the things it plays, so it never hangs up by itself.
    idleTimeout: 0,
    async fetch(req) {
      if (req.method === "GET") return Response.json({ data: models.map((id) => ({ id })) });
      const anthropic = new URL(req.url).pathname.endsWith("/messages");
      const sent = (await req.json()) as Request;
      const body = anthropic ? fromAnthropic(sent) : sent;
      requests.push(body);
      const fault = control.fault?.(body, requests.length);
      const stream = (text: string | ReadableStream) => new Response(text, { headers: { "content-type": "text/event-stream" } });
      // An error with no words, because Bun would print them over the test's own output.
      if (fault === "drop") return stream(new ReadableStream({ start: (c) => c.error() }));
      if (typeof fault === "object" && "hangMs" in fault) await Bun.sleep(fault.hangMs);
      else if (typeof fault === "object" && "status" in fault) return new Response(fault.body ?? "the provider is having a bad night", { status: fault.status, headers: fault.headers });
      // The script is the last message a person wrote that carries directives; a note keyser adds on its own has none.
      const own = (text: string) => (/\[\[(tool|say) /.test(text) ? text : text.replace(/\{\{(tool|say) /g, "[[$1 ").replace(/\}\}(?!\})/g, "]]"));
      const scripted = body.messages.map((m, i) => ({ m, i })).filter(({ m }) => m.role === "user" && /\[\[(tool|say) /.test(own(textOf(m.content)))).at(-1);
      const script = scripted ? own(textOf(scripted.m.content)) : "";
      const calls = [...script.matchAll(/\[\[tool (\{.*?\})\]\]/gs)].map((m) => JSON.parse(m[1]!) as { name: string; input: unknown });
      const done = scripted ? body.messages.slice(scripted.i).filter((m) => m.role === "tool").length : 0;
      const say = /\[\[say (.*?)\]\]/s.exec(script)?.[1] ?? "ok";
      const broken = typeof fault === "object" && "after" in fault ? fault : undefined;
      // Word by word where the stream is to go wrong, so that it can do so in the middle of a sentence.
      const reply = (anthropic ? anthropicReply : openAiReply)(fault === "empty" ? undefined : (calls[done] ?? { say }), `call_${requests.length}`, broken ? say.split(/(?<= )/) : [say]);
      if (!broken) return stream(reply.join(""));
      return stream(new ReadableStream({
        async start(c) {
          for (const piece of [...reply.slice(0, broken.after), ...(broken.send ? [broken.send] : []), ...(broken.then === "go on" ? reply.slice(broken.after) : [])]) {
            c.enqueue(piece);
            // Each on its own, as they come from a model. A cut would otherwise take back what was not sent yet.
            await Bun.sleep(10);
          }
          if (broken.then === "cut") c.error();
          else if (broken.then !== "silence") c.close();
        },
      }));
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
