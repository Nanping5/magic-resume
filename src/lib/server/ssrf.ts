import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { ResumeImportError } from "../resume-import-schema";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "instance-data",
]);

export interface VerifiedAddress {
  address: string;
  family: 4 | 6;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function isPrivateOrReservedIpv4Int(n: number): boolean {
  const a = (n >>> 24) & 0xff;
  const b = (n >>> 16) & 0xff;
  const c = (n >>> 8) & 0xff;
  // 0.0.0.0/8 (current network)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918)
  if (a === 10) return true;
  // 100.64.0.0/10 (CGNAT / shared address space)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24, 192.0.2.0/24, 192.88.99.0/24, 192.168.0.0/16
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
  if (a >= 224) return true;
  return false;
}

/**
 * Parses any valid IPv6 string (compressed, expanded, or IPv4-embedded) into a 128-bit BigInt.
 */
function ipv6ToBigInt(raw: string): bigint | null {
  let ip = raw;
  const lastColon = ip.lastIndexOf(":");
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes(".")) {
    const v4Part = ip.slice(lastColon + 1);
    const v4Int = ipv4ToInt(v4Part);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = ip.split("::");
  if (doubleColonParts.length > 2) return null;

  let groups: string[];
  if (doubleColonParts.length === 2) {
    const left = doubleColonParts[0] ? doubleColonParts[0].split(":") : [];
    const right = doubleColonParts[1] ? doubleColonParts[1].split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    groups = ip.split(":");
    if (groups.length !== 8) return null;
  }

  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
    value = (value << 16n) | BigInt(Number.parseInt(group, 16));
  }
  return value;
}

function inIpv6Cidr(addr: bigint, prefix: bigint, prefixBits: number): boolean {
  const shift = BigInt(128 - prefixBits);
  return (addr >> shift) === (prefix >> shift);
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  const family = isIP(ip);
  if (family === 4) {
    const n = ipv4ToInt(ip);
    if (n === null) return true;
    return isPrivateOrReservedIpv4Int(n);
  }

  if (family === 6) {
    const addr = ipv6ToBigInt(ip);
    if (addr === null) return true;

    // ::/128 (unspecified), ::1/128 (loopback), and ::/96 (deprecated IPv4-compatible IPv6)
    if (addr === 0n || addr === 1n) return true;
    if (inIpv6Cidr(addr, 0n, 96)) return true;

    // ::ffff:0:0/96 (IPv4-mapped IPv6) -> check embedded IPv4 address
    const v4MappedPrefix = 0x0000_0000_0000_0000_0000_ffff_0000_0000n;
    if (inIpv6Cidr(addr, v4MappedPrefix, 96)) {
      const embeddedV4 = Number(addr & 0xffff_ffffn);
      return isPrivateOrReservedIpv4Int(embeddedV4);
    }

    // ::ffff:0:0:0/96 (RFC 2765 IPv4-translated)
    const v4TranslatedPrefix = 0x0000_0000_0000_0000_ffff_0000_0000_0000n;
    if (inIpv6Cidr(addr, v4TranslatedPrefix, 96)) return true;

    // 64:ff9b::/96 (RFC 6052 Well-Known NAT64) & 64:ff9b:1::/48 (RFC 8215 Local-Use NAT64)
    if (inIpv6Cidr(addr, 0x0064_ff9b_0000_0000_0000_0000_0000_0000n, 96)) return true;
    if (inIpv6Cidr(addr, 0x0064_ff9b_0001_0000_0000_0000_0000_0000n, 48)) return true;

    // 100::/64 (RFC 6666 Discard-Only)
    if (inIpv6Cidr(addr, 0x0100_0000_0000_0000_0000_0000_0000_0000n, 64)) return true;

    // 2001::/23 (RFC 6890 IETF Protocol Assignments, incl. Teredo 2001::/32, Benchmarking 2001:2::/48, ORCHID)
    if (inIpv6Cidr(addr, 0x2001_0000_0000_0000_0000_0000_0000_0000n, 23)) return true;

    // 2001:db8::/32 (RFC 3849 Documentation)
    if (inIpv6Cidr(addr, 0x2001_0db8_0000_0000_0000_0000_0000_0000n, 32)) return true;

    // 2002::/16 (RFC 3056 6to4)
    if (inIpv6Cidr(addr, 0x2002_0000_0000_0000_0000_0000_0000_0000n, 16)) return true;

    // fc00::/7 (Unique Local Address: fc00..fdff)
    if (inIpv6Cidr(addr, 0xfc00_0000_0000_0000_0000_0000_0000_0000n, 7)) return true;

    // fe80::/10 (Link-local: fe80..febf)
    if (inIpv6Cidr(addr, 0xfe80_0000_0000_0000_0000_0000_0000_0000n, 10)) return true;

    // fec0::/10 (Deprecated Site-Local: fec0..feff)
    if (inIpv6Cidr(addr, 0xfec0_0000_0000_0000_0000_0000_0000_0000n, 10)) return true;

    // ff00::/8 (Multicast)
    if (inIpv6Cidr(addr, 0xff00_0000_0000_0000_0000_0000_0000_0000n, 8)) return true;

    return false;
  }

  return true;
}

export function isPrivateAiEndpointsAllowed(): boolean {
  return process.env.ALLOW_PRIVATE_AI_ENDPOINTS?.trim().toLowerCase() === "true";
}

/**
 * Validates that a target URL uses http(s) and does not resolve to loopback,
 * private RFC1918, link-local, special IPv6, or cloud metadata addresses.
 *
 * Returns the verified DNS addresses (empty when IP literal, `resolveDns: false`,
 * or `allowPrivate: true`) so callers can pin connections against DNS rebinding.
 */
export async function assertPublicEndpointUrl(
  rawUrl: string,
  options?: {
    resolveDns?: boolean;
    allowPrivate?: boolean;
    lookupFn?: typeof lookup;
  }
): Promise<VerifiedAddress[]> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ResumeImportError("invalidEndpoint", 400);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ResumeImportError("invalidEndpoint", 400);
  }

  const hostname = parsed.hostname
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "")
    .toLowerCase();
  if (!hostname) {
    throw new ResumeImportError("invalidEndpoint", 400);
  }

  const allowPrivate = options?.allowPrivate ?? isPrivateAiEndpointsAllowed();
  if (allowPrivate) {
    return [];
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new ResumeImportError("invalidEndpoint", 400);
  }

  const ipFamily = isIP(hostname);
  if (ipFamily === 4 || ipFamily === 6) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new ResumeImportError("invalidEndpoint", 400);
    }
    return [{ address: hostname, family: ipFamily }];
  }

  if (options?.resolveDns === false) {
    return [];
  }

  const resolveFn = options?.lookupFn ?? lookup;
  let records: Array<{ address: string; family: number }>;
  try {
    records = await resolveFn(hostname, { all: true, verbatim: true });
  } catch {
    throw new ResumeImportError("networkError", 502);
  }

  if (!records.length) {
    throw new ResumeImportError("invalidEndpoint", 400);
  }

  const verified: VerifiedAddress[] = [];
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new ResumeImportError("invalidEndpoint", 400);
    }
    const fam = record.family === 6 ? 6 : 4;
    verified.push({ address: record.address, family: fam });
  }
  return verified;
}

/**
 * Performs a Node undici fetch pinned to already-verified DNS IP addresses to
 * eliminate DNS-rebinding TOCTOU windows between SSRF checks and TCP connect.
 */
export async function fetchWithPinnedAddresses(
  url: string,
  init: RequestInit,
  addresses: VerifiedAddress[]
): Promise<Response> {
  if (!addresses.length || "WebSocketPair" in globalThis) {
    return fetch(url, init);
  }

  const expectedHost = new URL(url).hostname
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "")
    .toLowerCase();

  if (isIP(expectedHost)) {
    return fetch(url, init);
  }

  const packageName = "undici";
  const undici = await import(/* @vite-ignore */ packageName);
  const agent = new undici.Agent({
    connections: 4,
    keepAliveTimeout: 1000,
    keepAliveMaxTimeout: 2000,
    connect: {
      lookup(
        hostname: string,
        options: { all?: boolean; family?: number },
        callback: (err: NodeJS.ErrnoException | null, address?: unknown, family?: number) => void
      ) {
        const normalized = hostname.trim().replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
        if (normalized !== expectedHost) {
          const err = new Error(`Unexpected hostname during pinned connect: ${normalized}`) as NodeJS.ErrnoException;
          err.code = "ENOTFOUND";
          callback(err);
          return;
        }
        const filtered =
          options?.family === 4 || options?.family === 6
            ? addresses.filter((a) => a.family === options.family)
            : addresses;
        const chosen = filtered.length > 0 ? filtered : addresses;
        if (options?.all) {
          callback(null, chosen.map((a) => ({ address: a.address, family: a.family })));
        } else {
          callback(null, chosen[0].address, chosen[0].family);
        }
      },
    },
  });

  try {
    const response = await undici.fetch(url, {
      ...init,
      dispatcher: agent,
    } as Parameters<typeof undici.fetch>[1]);
    void agent.close().catch(() => {});
    return response as unknown as Response;
  } catch (error) {
    void agent.close().catch(() => {});
    throw error;
  }
}
