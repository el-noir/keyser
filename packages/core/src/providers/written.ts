// Tool calls that a model wrote into its answer. Small models for one's own computer are taught many ways to write a
// call, and where their server does not know the one they use, the call arrives as text and nothing happens.

import { parseArgs } from "./parts.ts";

export interface Written {
  /** What the model said before the calls. */
  text: string;
  calls: { name: string; args: string }[];
}

/** What stands around calls: tags, a fence, the marks at the end of a turn. */
const AROUND = /(?:\s|,|;|<\/?tool(?:_call)?s?>|<\/?function_calls?>|\[\/?TOOL_CALLS\]|<\|python_tag\|>|<\|(?:im_end|eot_id|eom_id|end)\|>|<\/s>|```(?:json|tool_call|tool_code)?)*/y;
/** Where calls can begin. Plain data counts only where its first key is one that a call begins with. */
const BEGIN = /<tool(?:_call)?s?>|\[TOOL_CALLS\]|<\|python_tag\|>|<function=|(?:```\w*\s*|(?:^|\n)\s*)(?:\[\s*)?\{\s*"(?:name|type|function)"/g;
/** The end of a text that has not all arrived, where it may be the first half of such a beginning. */
const HALF = /(?:<[|\w]*|\[\w*|`+\w*\s*|(?:^|\n)\s*)(?:\[\s*)?(?:\{\s*(?:"\w*)?)?$/;

/** How much of an answer can be shown while it is still being written. What may turn out to be a call waits for its end. */
export const sayable = (text: string): number => Math.min(...[text.search(BEGIN), text.search(HALF)].map((at) => (at < 0 ? text.length : at)));

const skip = (text: string, at: number): number => ((AROUND.lastIndex = at), AROUND.test(text) ? AROUND.lastIndex : at);

/** The end of the value in brackets that begins here, or -1 where it has none. */
function endOf(text: string, at: number): number {
  let depth = 0;
  let quoted = false;
  for (let i = at; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{" || c === "[") depth++;
    else if ((c === "}" || c === "]") && --depth === 0) return i + 1;
  }
  return -1;
}

/** `{"name": …, "arguments": {…}}` in its many spellings, and lists of them. Undefined for any other data. */
function callsIn(json: string, names: Set<string>): Written["calls"] | undefined {
  if (json.startsWith("[")) {
    const calls: Written["calls"] = [];
    for (let at = skip(json, 1); json[at] !== "]"; at = skip(json, at)) {
      const end = json[at] === "{" ? endOf(json, at) : -1;
      const inside = end < 0 ? undefined : callsIn(json.slice(at, end), names);
      if (!inside) return undefined;
      calls.push(...inside);
      at = end;
    }
    return calls.length ? calls : undefined;
  }
  const value = parseArgs(json) as Record<string, any>;
  const call = value.function && typeof value.function === "object" ? value.function : value;
  const args = call.arguments ?? call.parameters ?? call.input ?? {};
  if (typeof call.name !== "string" || !names.has(call.name)) return undefined;
  return [{ name: call.name, args: typeof args === "string" ? args : JSON.stringify(args) }];
}

/** `<function=name><parameter=key>value</parameter></function>`, as some models for code write it. Every value is text. */
function tagged(text: string, at: number, names: Set<string>): { calls: Written["calls"]; end: number } | undefined {
  const [whole, name, inside] = /^<function=([\w-]+)>([\s\S]*?)(?:<\/function>|$)/.exec(text.slice(at)) ?? [];
  if (!whole || !names.has(name!)) return undefined;
  const values = [...inside!.matchAll(/<parameter=([\w-]+)>\n?([\s\S]*?)\n?<\/parameter>/g)].map(([, key, value]) => [key!, value!]);
  return { calls: [{ name: name!, args: JSON.stringify(Object.fromEntries(values)) }], end: at + whole.length };
}

/**
 * The calls an answer ends with. Only what stands at the very end counts, and only where all of it is calls of tools
 * that exist: a call that is shown as an example, with words after it, stays what it is.
 */
export function writtenCalls(text: string, names: Set<string>): Written | undefined {
  for (const found of text.matchAll(BEGIN)) {
    const calls: Written["calls"] = [];
    let at = skip(text, found.index);
    while (at < text.length) {
      let next: { calls?: Written["calls"]; end: number } | undefined;
      if (text[at] === "{" || text[at] === "[") {
        const end = endOf(text, at);
        next = end < 0 ? undefined : { calls: callsIn(text.slice(at, end), names), end };
      } else next = tagged(text, at, names);
      if (!next?.calls) break;
      calls.push(...next.calls);
      at = skip(text, next.end);
    }
    if (at >= text.length && calls.length) return { text: text.slice(0, found.index).trimEnd(), calls };
  }
  return undefined;
}
