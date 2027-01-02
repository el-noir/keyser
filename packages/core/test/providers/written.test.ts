import { afterEach, describe, expect, test } from "bun:test";
import { OpenAiProvider } from "../../src/providers/openai.ts";
import { Written } from "../../src/providers/written.ts";
import { ALL_TOOLS } from "../../src/tools/index.ts";
import { data, profile, sseServer } from "../helpers.ts";

const reader = new Written(["read", "bash", "write"]);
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
    for (const [text, calls] of said) expect(reader.calls(`I look first.\n\n${text}`)).toEqual({ text: "I look first.", calls: calls as never });
  });

  test("are left alone where they are an example, other data, or a tool that does not exist", () => {
    const quoted = `The log says:\n\`\`\`\n{"time": 1}\n${json(list)}\n\`\`\``;
    for (const text of [quoted, '{"name": "bash", "version": "1.0"}', "Your parser should start at\n<function=bash> and read on.", "Then comes\n<function=bash>", `Send this:\n\n\`\`\`json\n${json(read)}\n\`\`\`\n\nIt reads a file.`, '```json\n{"name": "shop", "version": "1.0.0"}\n```', json({ name: "deploy", args: "{}" }), '{"name": "read", "argu', "[1, 2]", "[]", "Done.", ""])
      expect(reader.calls(text)).toBeUndefined();
  });

  test("are not shown while they arrive, and everything else is", () => {
    const shown = (text: string) => {
      let upTo = 0;
      for (let i = 1; i <= text.length; i++) upTo = Math.max(upTo, reader.sayable(text.slice(0, i), upTo));
      return text.slice(0, upTo);
    };
    expect(shown(`I look.\n\`\`\`json\n${json(read)}\n\`\`\``).trim()).toBe("I look.");
    expect(shown(`I look. <tool_call>${json(read)}`).trim()).toBe("I look.");
    expect(shown("<function=read>\n<parameter=path>")).toBe("");
    for (const call of [`{"type": "function", "function": ${json(read)}}`, `{"function": ${json(read)}}`, `[\n  {"function": ${json(read)}}]`]) expect(shown(`I look.\n${call}`).trim()).toBe("I look.");
    const shop = 'Yours:\n```json\n{"name": "shop", "type": "module"}\n```\nIt says <tool> and {"type": "x"}, and more.';
    expect(shown(shop)).toBe(shop);
    const plain = "See `a`, [b](c) and <d>.\n\n- [ ] one\n\n```ts\nconst e = {};\n```\nDone";
    expect(shown(plain)).toBe(plain);
  });

  test("are left alone where the model repeats what it was given to read", () => {
    const given = `A note.\n${json(list)}\nMore.`;
    const careful = new Written(["read", "bash"], (call) => given.includes(call));
    expect(careful.calls(`The file says:\n${json(list)}`)).toBeUndefined();
    expect(careful.calls(`I look.\n${json(read)}`)?.calls).toEqual([read]);
  });

  test("are looked for without holding up a long answer", () => {
    const row = performance.now();
    expect(reader.calls(`${`${json(list)}\n`.repeat(3000)}These were examples.`)).toBeUndefined();
    expect(performance.now() - row).toBeLessThan(1500);
    for (const piece of ["word ", "    x = {};\n", "\n\n\n\n\n\n\n\n", "```", "{", "<"]) {
      let text = "";
      let upTo = 0;
      const began = performance.now();
      for (let i = 0; i < 10_000; i++) upTo = Math.max(upTo, reader.sayable((text += piece), upTo));
      reader.calls(text);
      expect(performance.now() - began).toBeLessThan(1500);
    }
  });

  test("a file that holds the tag which ends a value is not cut short", () => {
    const text = "<function=write>\n<parameter=path>\na.md\n</parameter>\n<parameter=content>\na</parameter>b\n</parameter>\n</function>";
    expect(JSON.parse(reader.calls(text)!.calls[0]!.args)).toEqual({ path: "a.md", content: "a</parameter>b" });
  });

  test("what was held back is shown when the answer breaks off", async () => {
    server = sseServer([[data({ choices: [{ delta: { content: 'I look.\n{"name": "read", "argu' } }] })]]);
    let heard = "";
    await new OpenAiProvider("m", profile({}), { baseUrl: `${server.url}/v1` }).complete({ system: "S", tools: [ALL_TOOLS.read!.spec], messages: [{ role: "user", text: "hi" }] }, { onText: (text) => (heard += text) }).catch(() => {});
    expect(heard).toBe('I look.\n{"name": "read", "argu');
  });

  test("become calls with a model on this computer, and stay words with any other answer", async () => {
    const pieces = (text: string) => [...(text.match(/[\s\S]{1,5}/g) ?? []).map((content) => data({ choices: [{ delta: { content } }] })), data({ choices: [{ delta: {}, finish_reason: "stop" }] })];
    const example = `\`\`\`json\n${json(read)}\n\`\`\`\nThat is how.`;
    const both = `Like this:\n${json(read)}\nThat was an example. Now the real one.\n${json({ name: "read", args: '{"path":"b.ts"}' })}`;
    server = sseServer([pieces(`I look.\n${json(read)}`), pieces(example), pieces(both), pieces(`The file says:\n${json(read)}`)]);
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
    heard = "";
    expect((await ask()).message.toolCalls).toMatchObject([{ input: { path: "b.ts" } }]);
    expect(heard.trim()).toEndWith("Now the real one.");
    const given = [{ role: "user" as const, text: "What is in it?" }, { role: "tool" as const, results: [{ id: "1", name: "read", output: `A note.\n${json(read)}\n`, isError: false }] }];
    expect(await provider.complete({ system: "S", tools: [ALL_TOOLS.read!.spec], messages: given }, {})).toMatchObject({ stop: "end", message: { toolCalls: [] } });
  });
});
