// Tool calls that a model wrote into its answer. Small models for one's own computer are taught many ways to write a
// call, and where their server does not know the one they use, the call arrives as text and nothing happens.

import { parseArgs } from "./parts.ts";

type Call = { name: string; args: string };

const TAG = String.raw`<\/?tool(?:_call)?s?>|<\/?function_calls?>|\[\/?TOOL_CALLS\]|<\|python_tag\|>`;
/** What may stand around calls: tags, a fence, the marks at the end of a turn. */
const AROUND = new RegExp(String.raw`(?:\s|,|;|${TAG}|<\|(?:im_end|eot_id|eom_id|end)\|>|<\/s>|` + "```(?:json|tool_call|tool_code)?)*", "y");
/** The end of a text that has not all arrived, where it may be the first half of a call. */
const HALF = /(?:(?:<[|\w]*>?|\[\w*\]?|`{1,3}\w*)\s*|(?:^|\n)\s*)(?:\[\s*)?(?:\{[\s\w":,{]*|<function=\w*)?$/;

const skip = (text: string, at: number): number => ((AROUND.lastIndex = at), AROUND.test(text) ? AROUND.lastIndex : at);

/** The end of the value in brackets that begins here, or -1 where it has none. */
function endOf(text: string, at: number): number {
  let depth = 0;
  for (const { 0: piece, index } of text.slice(at).matchAll(/"(?:[^"\\]+|\\[\s\S])*"?|[{}[\]]/g)) {
    if (piece === "{" || piece === "[") depth++;
    else if (piece[0] !== '"' && --depth === 0) return at + index + 1;
  }
  return -1;
}

/** Reads the calls of these tools, and only of these, out of what a model wrote. */
export class Written {
  private begin: RegExp;
  private names: Set<string>;

  /** `quoted` says whether a call stands word for word in what the model was given to read. Then it only repeats it. */
  constructor(names: string[], private quoted: (call: string) => boolean = () => false) {
    this.names = new Set(names);
    const one = `(?:${names.join("|")})`;
    this.begin = new RegExp(String.raw`(?:(?:${TAG}|` + "```\\w*" + String.raw`)\s*|(?:^|\n)[ \t]*)(?:\[\s*)?(?:\{\s*(?:(?:"type"\s*:\s*"function"\s*,\s*)?"function"\s*:\s*\{\s*)?"name"\s*:\s*"${one}"|<function=${one}>)`, "g");
  }

  /** How much of an answer can be shown while it is still being written, of which `shown` letters are. What may turn out to be a call waits for its end. */
  sayable(text: string, shown: number): number {
    this.begin.lastIndex = shown;
    const half = Math.max(shown, text.length - 200);
    const at = text.slice(half).search(HALF);
    return this.begin.exec(text)?.index ?? (at < 0 ? text.length : half + at);
  }

  /** `{"name": …, "arguments": {…}}` in its many spellings, and lists of them. Undefined for any other data. */
  private inData(json: string): Call[] | undefined {
    const calls = [parseArgs(`{"calls":${json}}`).calls].flat().map((value: any): Call | undefined => {
      const call = value?.function?.name ? value.function : value;
      const args = call?.arguments ?? call?.parameters ?? call?.input;
      return args === undefined || !this.names.has(call.name) ? undefined : { name: call.name, args: typeof args === "string" ? args : JSON.stringify(args) };
    });
    return calls.every((call) => call !== undefined) ? calls : undefined;
  }

  /** `<function=name><parameter=key>value</parameter></function>`, as some models for code write it. Every value is text. */
  private tagged(text: string): { calls?: Call[]; length: number } {
    const [whole = "", name = "", inside = "", closed] = /^<function=([\w-]+)>\s*((?:<parameter=[\w-]+>[\s\S]*?<\/parameter>\s*(?=<parameter=|<\/function>|$))*)(<\/function>)?/.exec(text) ?? [];
    const values = [...inside.matchAll(/<parameter=([\w-]+)>\n?([\s\S]*?)\n?<\/parameter>\s*(?=<parameter=|$)/g)].map(([, key, value]) => [key!, value!]);
    return { ...(this.names.has(name) && (closed || values.length) ? { calls: [{ name, args: JSON.stringify(Object.fromEntries(values)) }] } : {}), length: whole.length };
  }

  /**
   * The calls an answer ends with, and what was said before them. Only what stands at the very end counts, and only
   * where all of it is calls: one with words after it is an example, and one inside a longer quote is somebody else's.
   */
  calls(text: string): { text: string; calls: Call[] } | undefined {
    let past = 0;
    for (const found of text.matchAll(new RegExp(this.begin, "g"))) {
      // Every call of a row that ends in other words ends in them as well.
      if (found.index < past) continue;
      const before = text.slice(0, found.index);
      const calls: Call[] = [];
      for (let at = (before.split("```").length % 2) ? skip(text, found.index) : -1; at >= 0; ) {
        if (at >= text.length) return { text: before.trimEnd(), calls };
        const end = text[at] === "{" || text[at] === "[" ? endOf(text, at) : -1;
        const next = end < 0 ? this.tagged(text.slice(at)) : { calls: this.inData(text.slice(at, end)), length: end - at };
        calls.push(...(next.calls ?? []));
        past = at;
        at = next.calls && !this.quoted(text.slice(at, at + next.length)) ? skip(text, at + next.length) : -1;
      }
    }
    return undefined;
  }
}
