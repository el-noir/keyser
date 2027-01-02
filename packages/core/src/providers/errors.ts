// What a failure at a model provider means. Every wire asks here, so the same trouble is treated the same way whether
// it came as a status, as an event in the middle of an answer, or as a connection that is no longer there.
import { ProviderError, type Trouble } from "../types.ts";

const WHY: Record<Trouble, string> = {
  network: "The connection dropped.",
  certificate: "The secure connection could not be checked.",
  silent: "The model went quiet.",
  busy: "The provider is overloaded or down.",
  limit: "The provider's rate limit is reached.",
  server: "The provider had a problem with the request.",
  damaged: "The answer arrived damaged.",
};

export const trouble = (kind: Trouble, message: string, more: { status?: number; why?: string; waitMs?: number } = {}) => new ProviderError(message, { trouble: kind, why: WHY[kind], ...more });

/** The answer ended before it was finished, and nothing said why. */
export const cutShort = () => trouble("network", "The model's answer stopped before it was finished");

/**
 * A bill that is not paid looks like a rate limit to some providers, and waiting does not pay it. The word "billing"
 * alone says nothing: one provider puts it in every rate limit.
 */
const UNPAID = /insufficient[_ ]quota|billing_(error|not_active|hard_limit)|credit balance|(out of|insufficient|not enough) (credits?|funds|balance)|payment required/i;

function kindOf(status: number | undefined, code: string): Trouble | undefined {
  if (status !== undefined) {
    if (status === 429) return "limit";
    if (status === 500) return "server";
    if (status === 408 || status === 409 || status === 425 || (status > 501 && status !== 505)) return "busy";
    return undefined;
  }
  if (/rate_?limit|too_many_requests|resource_exhausted|throttl/i.test(code)) return "limit";
  if (/overloaded|unavailable|time_?out|deadline|gateway|capacity/i.test(code)) return "busy";
  if (/invalid|authentication|permission|unauthori[sz]ed|forbidden|not_found|too_large|too_long|unsupported|context_length|policy|precondition/i.test(code)) return undefined;
  return "server";
}

/** How long the provider asked to wait, from the headers it may use or from the text of its error. */
export function waitAsked(headers: Headers | undefined, text = ""): number | undefined {
  const ms = Number(headers?.get("retry-after-ms") || NaN);
  if (ms > 0) return ms;
  const after = headers?.get("retry-after");
  // Seconds, or the moment itself written as a date.
  if (after) return [Number(after) * 1000, Date.parse(after) - Date.now()].find((v) => v > 0);
  const told = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(text)?.[1];
  if (told) return Number(told) * 1000;
  const words = /(?:try again|retry) in (?:(\d+)h)?\s*(?:(\d+)m(?!s))?\s*(?:([\d.]+)(ms|s)\b)?/i.exec(text);
  const wait = words ? Number(words[1] ?? 0) * 3_600_000 + Number(words[2] ?? 0) * 60_000 + Number(words[3] ?? 0) * (words[4]?.toLowerCase() === "ms" ? 1 : 1000) : 0;
  return wait > 0 ? wait : undefined;
}

/**
 * The provider said no, with a status or with an error in the middle of its answer. `code` is its own short word for
 * the reason, `text` everything it said, and `message` how that is put in an error.
 */
export function refusal(message: string, said: { status?: number; code?: string; text?: string; headers?: Headers }): ProviderError {
  // Some give the status as the code, as a number or in quotes.
  const status = said.status ?? (/^[45]\d\d$/.test(said.code ?? "") ? Number(said.code) : undefined);
  const text = `${said.code ?? ""} ${said.text ?? message}`;
  const kind = UNPAID.test(text) ? undefined : kindOf(status, said.code ?? "");
  const waitMs = kind === "limit" || kind === "busy" ? waitAsked(said.headers, text) : undefined;
  return kind ? trouble(kind, message, { ...(status !== undefined ? { status } : {}), ...(waitMs ? { waitMs } : {}) }) : new ProviderError(message, { status });
}

/** The same for the error object most providers put in a stream or a body: `{ code, type, status, message }`. */
export function refusalIn(error: unknown, prefix: string): ProviderError {
  const e = (error && typeof error === "object" ? error : { message: error }) as { code?: unknown; type?: unknown; status?: unknown; message?: unknown; metadata?: { raw?: unknown } };
  const text = JSON.stringify(error) ?? "";
  // A number says more than a word, and a word of the provider's own more than a general type.
  const code = [e.code, e.status, e.type].filter((c) => typeof c === "string" || typeof c === "number").map(String);
  // A service that passes requests on puts the words of the one behind it here. Its own say only that there was an error.
  const behind = typeof e.metadata?.raw === "string" ? ` (${e.metadata.raw.slice(0, 500)})` : "";
  return refusal(`${prefix}: ${typeof e.message === "string" && e.message ? `${e.message}${behind}` : text.slice(0, 500)}`, { code: code.find((c) => /^[45]\d\d$/.test(c)) ?? code.join(" "), text });
}

const CERTIFICATE = /CERT|SELF_SIGNED|UNABLE_TO_|ERR_TLS|ERR_SSL/;
/** Codes of errors that are not about the connection: an address that is none, a file that cannot be read. */
const NOT_CONNECTION = /^(ERR_INVALID\w*|E(NOENT|ACCES|PERM|ISDIR|NOTDIR|MFILE|NFILE|NOSPC|ROFS))$/;

/** The request could not be made. An error that is not about the connection, such as being signed out, comes back as it is. */
export function connectionError(err: unknown, host: string): unknown {
  // An error with a status is the provider's own answer.
  if (err instanceof ProviderError || !(err instanceof Error) || (err as { status?: unknown }).status !== undefined) return err;
  const code = codeOf(err);
  if (CERTIFICATE.test(code)) return trouble("certificate", `The secure connection to ${host} could not be checked (${code}). If your network uses its own certificates, set NODE_EXTRA_CA_CERTS to their file`);
  if (code ? NOT_CONNECTION.test(code) : !/socket|unable to connect|fetch failed|network|timed out/i.test(err.message)) return err;
  return trouble("network", `No connection to ${host} (${code || err.message})`, { why: `There is no connection to ${host}.` });
}

/** The connection broke while the answer came over it. */
export const dropped = (err: unknown, host: string): unknown => (err instanceof ProviderError ? err : trouble("network", `The connection to ${host} dropped (${codeOf(err) || String(err)})`));

/** The short name of a failure, which the SDK keeps one level down. */
function codeOf(err: unknown): string {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | undefined;
  return String(e?.code ?? e?.cause?.code ?? "");
}
