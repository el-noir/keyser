import { afterEach, describe, expect, test } from "bun:test";
import { OpenAiProvider } from "../../src/providers/openai.ts";
import { sayable, writtenCalls } from "../../src/providers/written.ts";
import { ALL_TOOLS } from "../../src/tools/index.ts";
import { data, profile, sseServer } from "../helpers.ts";

const names = new Set(["read", "bash"]);
const read = { name: "read", args: '{"path":"a.ts"}' };
const list = { name: "bash", args: '{"command":"ls {a,b} \\"x\\""}' };
const json = (call: { name: string; args: string }, key = "arguments") => `{"name": "${call.name}", "${key}": ${call.args}}`;
let server: ReturnType<typeof sseServer> | undefined;
afterEach(() => { server?.stop(); server = undefined; });

describe("tool calls that a model wrote as text", () => {
  test("are read in each way that models are taught to write them", () => {
    const said: [string, object[]][] = [
      [json(read), [read]],
      [`\n${json(read, "parameters")}<|eom_id|>`, [read]],
      [`\`\`\`json\n${json(read)}\n\`\`\``, [read]],
      [`<tool_call>\n${json(read)}\n</tool_call>\n<tool_call>\n${json(list)}\n</tool_call>`, [read, list]],
      [`<tool_call>\n${json(read)}`, [read]],
      [`<tools>\n${json(read)}\n</tools>`, [read]],
      [`[TOOL_CALLS] [${json(read)}, ${json(list)}]`, [read, list]],
      [`<|python_tag|>{"type": "function", "function": ${json(read, "parameters")}}`, [read]],
      ["<function=read>\n<parameter=path>\na.ts\n</parameter>\n</function>\n</tool_call>", [read]],
    ];
    for (const [text, calls] of said) expect(writtenCalls(`I look first.\n\n${text}`, names)).toEqual({ text: "I look first.", calls: calls as never });
  });

  test("are left alone where they are an example, other data, or a tool that does not exist", () => {
    for (const text of [`Send this:\n\n\`\`\`json\n${json(read)}\n\`\`\`\n\nIt reads a file.`, '```json\n{"name": "shop", "version": "1.0.0"}\n```', json({ name: "deploy", args: "{}" }), '{"name": "read", "argu', "[1, 2]", "[]", "Done.", ""])
      expect(writtenCalls(text, names)).toBeUndefined();
  });

  test("are not shown while they arrive, and everything else is", () => {
    const shown = (text: string) => text.slice(0, Math.max(...[...text].map((_, i) => sayable(text.slice(0, i + 1)))));
    expect(shown(`I look.\n\`\`\`json\n${json(read)}\n\`\`\``).trim()).toBe("I look.");
    expect(shown(`I look. <tool_call>${json(read)}`).trim()).toBe("I look.");
    const plain = "See `a`, [b](c) and <d>.\n\n- [ ] one\n\n```ts\nconst e = {};\n```\nDone";
    expect(shown(plain)).toBe(plain);
  });

  test("become calls with a model on this computer, and stay words with any other answer", async () => {
    const pieces = (text: string) => [...(text.match(/[\s\S]{1,5}/g) ?? []).map((content) => data({ choices: [{ delta: { content } }] })), data({ choices: [{ delta: {}, finish_reason: "stop" }] })];
    const example = `\`\`\`json\n${json(read)}\n\`\`\`\nThat is how.`;
    server = sseServer([pieces(`I look.\n${json(read)}`), pieces(example)]);
    const provider = new OpenAiProvider("m", profile({}), { baseUrl: `${server.url}/v1` });
    let heard = "";
    const ask = () => provider.complete({ system: "S", tools: [ALL_TOOLS.read!.spec], messages: [{ role: "user", text: "hi" }] }, { onText: (text) => (heard += text) });
    const first = await ask();
    expect(first.stop).toBe("tool_use");
    expect(first.message).toMatchObject({ text: "I look.", toolCalls: [{ name: "read", input: { path: "a.ts" } }] });
    expect(heard.trim()).toBe("I look.");
    heard = "";
    expect(await ask()).toMatchObject({ stop: "end", message: { text: example, toolCalls: [] } });
    expect(heard).toBe(example);
  });
});
