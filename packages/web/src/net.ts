// Which addresses a web tool may reach. A page the agent reads can ask it to fetch anything, so addresses that only
// exist inside the user's network are refused: the router, cloud metadata, other machines on the LAN.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export type AddressKind = "public" | "loopback" | "private";

export function addressKind(ip: string): AddressKind {
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127) return "loopback";
    if (a === 0 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a >= 224) return "private";
    return "public";
  }
  const v6 = ip.toLowerCase();
  if (v6 === "::1") return "loopback";
  if (v6 === "::" || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || /^ff/.test(v6)) return "private";
  return "public";
}

export type Lookup = (host: string) => Promise<string[]>;

export const systemLookup: Lookup = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

/** True when requests leave through a proxy, which then does the name lookup instead of this machine. */
export const viaProxy = (env: Record<string, string | undefined> = process.env) => Boolean(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy);

/**
 * Where a host name leads. A name that resolves to several addresses is as private as its most private one.
 * A name that cannot be looked up here is "unknown": behind a proxy that is normal, anywhere else the fetch will fail on its own.
 */
export async function hostKind(host: string, resolve: Lookup = systemLookup): Promise<AddressKind | "unknown"> {
  const bare = host.replace(/^\[|\]$/g, "");
  if (bare.toLowerCase() === "localhost" || bare.toLowerCase().endsWith(".localhost")) return "loopback";
  let addresses: string[];
  if (isIP(bare)) addresses = [bare];
  else {
    try {
      addresses = await resolve(bare);
    } catch {
      return "unknown";
    }
  }
  const kinds = addresses.map(addressKind);
  return kinds.includes("private") ? "private" : kinds.includes("loopback") ? "loopback" : kinds.length ? "public" : "unknown";
}
