// How much a model server on the person's own machine or network lets the model read at once. Such servers often start
// with room for very little: Ollama with 4,096 tokens on most computers. What does not fit is refused in the middle of
// the work, and older versions of Ollama cut it off without a word, so that the agent went on with half of its
// instructions or of its work gone. So the server is asked, in the way each kind of server answers.
import { ProviderError } from "../types.ts";

export interface Room {
  tokens: number;
  /** What the person does to get more. */
  more: string;
}

/** Thrown when not even the agent's own instructions fit. No summary of the conversation helps against that. */
export class NoRoom extends ProviderError {}

type Json = Record<string, any> | undefined;

async function ask(url: string, key?: string, signal?: AbortSignal, post?: unknown): Promise<Json> {
  try {
    const limit = post ? [] : [AbortSignal.timeout(1500)];
    const r = await fetch(url, { signal: AbortSignal.any([...(signal ? [signal] : []), ...limit]), ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}), ...(post ? { method: "POST", body: JSON.stringify(post) } : {}) });
    return r.ok ? ((await r.json()) as Json) : undefined;
  } catch {
    return undefined;
  }
}

const named = (list: unknown, model: string): Json => {
  const names = [model, `${model}:latest`].map((n) => n.toLowerCase());
  return Array.isArray(list) ? (list as Json[]).find((m) => [m?.id, m?.name, m?.model].some((n) => names.includes(String(n).toLowerCase()))) : undefined;
};

/** What the server says it has room for, or undefined where it does not say. */
export async function roomOn(baseUrl: string, model: string, key?: string, signal?: AbortSignal): Promise<Room | undefined> {
  const { origin } = new URL(baseUrl);
  const [ollama, studio, llama, models] = await Promise.all([`${origin}/api/ps`, `${origin}/api/v0/models`, `${origin}/props`, `${baseUrl.replace(/\/$/, "")}/models`].map((url) => ask(url, key, signal)));
  let loaded = named(ollama?.models, model);
  if (Array.isArray(ollama?.models) && !loaded) {
    // How much room a model gets is settled when it is loaded, and the first message would load it in any case.
    await ask(`${origin}/api/generate`, key, signal, { model });
    loaded = named((await ask(`${origin}/api/ps`, key, signal))?.models, model);
  }
  const room = (tokens: unknown, how: string) => (typeof tokens === "number" && tokens > 0 ? { tokens, more: `${how} Then try again.` } : undefined);
  return (
    room(loaded?.context_length, "Give it more: in the Ollama app under Settings, Context length, or by starting Ollama with OLLAMA_CONTEXT_LENGTH=32768 set.") ??
    room(named(studio?.data, model)?.loaded_context_length, "Load the model again in LM Studio with a longer context length, such as 32768.") ??
    room(llama?.default_generation_settings?.n_ctx, "Start the server with a larger context, such as -c 32768.") ??
    room(named(models?.data, model)?.max_model_len, "Start the server with a larger --max-model-len.")
  );
}
