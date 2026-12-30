// The evidence log of an engagement: one line per thing that happened, each carrying the hash of the line before
// it. Change or remove a line later and every hash after it stops matching, so the log shows it was touched.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export interface EvidenceEntry {
  n: number;
  t: string;
  /** "start", "request" (let through), "blocked" (refused by the scope lock), "action" (a tool the agent used), "finding". */
  kind: string;
  [key: string]: unknown;
  prev: string;
  hash: string;
}

const GENESIS = "0".repeat(64);

/** Keys in a fixed order, so the same entry always hashes the same. */
const canonical = (value: unknown): string =>
  value === null || typeof value !== "object" ? JSON.stringify(value) ?? "null" : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.keys(value as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;

const hashOf = (entry: Omit<EvidenceEntry, "hash">) => createHash("sha256").update(canonical(entry)).digest("hex");

export class EvidenceLog {
  private n = 0;
  private last = GENESIS;

  constructor(readonly file: string) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
    const tail = lines.at(-1);
    if (tail) {
      try {
        const entry = JSON.parse(tail) as EvidenceEntry;
        this.n = entry.n;
        this.last = entry.hash;
      } catch {
        // A damaged last line still counts as a line, so the next entry cannot hide it.
        this.n = lines.length;
        this.last = createHash("sha256").update(tail).digest("hex");
      }
    }
  }

  add(kind: string, data: Record<string, unknown> = {}): void {
    const entry = { ...data, n: ++this.n, t: new Date().toISOString(), kind, prev: this.last };
    this.last = hashOf(entry as Omit<EvidenceEntry, "hash">);
    appendFileSync(this.file, JSON.stringify({ ...entry, hash: this.last }) + "\n", { mode: 0o600 });
  }
}

export interface EvidenceCheck {
  ok: boolean;
  entries: EvidenceEntry[];
  /** The number of the first line that does not follow from the one before it. */
  brokenAt?: number;
  /** The hash of the last line: quote it in a report, and the log cannot be swapped for another afterwards. */
  head: string;
}

/** Reads the log and checks every link of the chain. */
export function verifyEvidence(file: string): EvidenceCheck {
  const entries: EvidenceEntry[] = [];
  let prev = GENESIS;
  let line = 0;
  for (const raw of existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []) {
    line++;
    let entry: EvidenceEntry;
    try {
      entry = JSON.parse(raw) as EvidenceEntry;
    } catch {
      return { ok: false, entries, brokenAt: line, head: prev };
    }
    const { hash, ...rest } = entry;
    if (entry.prev !== prev || entry.n !== line || hashOf(rest as Omit<EvidenceEntry, "hash">) !== hash) return { ok: false, entries, brokenAt: line, head: prev };
    entries.push(entry);
    prev = hash;
  }
  return { ok: true, entries, head: prev };
}
