// The lock on the link between a phone and the hub. The page a phone loads comes over plain http, where a browser
// offers no encryption of its own, so both sides use the same audited library (noble) and the same few lines: a
// curve25519 key agreement, SHA-512 to make the key, and XSalsa20-Poly1305 to seal each message.
//
// Each connection makes a key of its own from three things: a key pair each side makes for that connection alone, and
// the secret both already hold (the code that was scanned, or the key the phone was given when it was let in). Someone
// who records the traffic and later learns the secret still cannot read it, and someone without the secret cannot take
// part at all. Every message carries its place in the order, so one that is repeated, dropped or moved is refused.
import { xsalsa20poly1305 } from "@noble/ciphers/salsa.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { sha512 } from "@noble/hashes/sha2.js";

const text = new TextEncoder();
const LABEL = text.encode("keyser phone link 1");

export type Side = "phone" | "hub";

export const randomKey = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));
export function newPair(): { publicKey: Uint8Array; secretKey: Uint8Array } {
  const secretKey = randomKey();
  return { publicKey: x25519.getPublicKey(secretKey), secretKey };
}

/** Bytes as text that is safe in a link. */
export function toText(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** The bytes back, or null when the text is not what toText makes. */
export function fromText(s: unknown, length?: number): Uint8Array | null {
  if (typeof s !== "string" || !/^[\w-]*$/.test(s)) return null;
  try {
    const raw = atob(s.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    return length === undefined || bytes.length === length ? bytes : null;
  } catch {
    return null;
  }
}

function join(...parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/** One side of a sealed connection. */
export class Channel {
  #key: Uint8Array;
  #side: Side;
  #sent = 0;
  #got = 0;

  /** `mine` is this side's secret key for the connection, `theirs` the other side's public key, `secret` what both hold. */
  constructor(side: Side, mine: { publicKey: Uint8Array; secretKey: Uint8Array }, theirs: Uint8Array, secret: Uint8Array) {
    const [phone, hub] = side === "phone" ? [mine.publicKey, theirs] : [theirs, mine.publicKey];
    this.#key = sha512(join(LABEL, x25519.getSharedSecret(mine.secretKey, theirs), secret, phone, hub)).slice(0, 32);
    this.#side = side;
  }

  #nonce(from: Side, count: number): Uint8Array {
    const nonce = new Uint8Array(24);
    nonce[0] = from === "phone" ? 1 : 2;
    new DataView(nonce.buffer).setBigUint64(16, BigInt(count));
    return nonce;
  }

  seal(message: unknown): Uint8Array {
    return xsalsa20poly1305(this.#key, this.#nonce(this.#side, this.#sent++)).encrypt(text.encode(JSON.stringify(message)));
  }

  /** The message, or null when it was not sealed by the other side of this connection, or is not the next one in order. */
  open<T>(sealed: Uint8Array): T | null {
    let plain: Uint8Array;
    try {
      plain = xsalsa20poly1305(this.#key, this.#nonce(this.#side === "phone" ? "hub" : "phone", this.#got)).decrypt(sealed);
    } catch {
      return null;
    }
    this.#got++;
    try {
      return JSON.parse(new TextDecoder().decode(plain)) as T;
    } catch {
      return null;
    }
  }
}
