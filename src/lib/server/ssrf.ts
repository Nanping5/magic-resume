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

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  const family = isIP(ip);
  if (family === 4) {
    const n = ipv4ToInt(ip);
    if (n === null) return true;
    const a = (n >>> 24) & 0xff;
    const b = (n >>> 16) & 0xff;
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
    // 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (((n >>> 8) & 0xff) === 0 || ((n >>> 8) & 0xff) === 2)) return true;
    // 198.18.0.0/15 (benchmarking)
    if (a === 198 && (b === 18 || b === 19)) return true;
    // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
    if (a >= 224) return true;
    return false;
  }

  if (family === 6) {
    // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or ::ffff:7f00:1
    if (ip.startsWith("::ffff:")) {
      const mapped = ip.slice(7);
      if (isIP(mapped) === 4) {
        return isPrivateOrReservedIp(mapped);
      }
      const hexParts = mapped.split(":");
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0], 16);
        const lo = Number.parseInt(hexParts[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isPrivateOrReservedIp(v4);
        }
      }
    }
    // :: (unspecified) and ::1 (loopback)
    if (ip === "::" || ip === "::1") return true;
    // fc00::/7 (Unique Local Address: fc.. / fd..)
    if (/^f[cd][0-9a-f]{2}:/.test(ip)) return true;
    // fe80::/10 (Link-local: fe80..febf)
    if (/^fe[89ab][0-9a-f]:/.test(ip)) return true;
    // ff00::/8 (Multicast)
    if (ip.startsWith("ff")) return true;
    return false;
  }

  return true;
}

export function isPrivateAiEndpointsAllowed(): boolean {
  return process.env.ALLOW_PRIVATE_AI_ENDPOINTS?.trim().toLowerCase() === "true";
}

/**
 * Validates that a target URL does not resolve to loopback, private RFC1918,
 * link-local, or cloud metadata IP addresses (SSRF protection).
 * Set ALLOW_PRIVATE_AI_ENDPOINTS=true to explicitly allow self-hosted LAN endpoints.
 */
export async function assertPublicEndpointUrl(
  rawUrl: string,
  options?: { resolveDns?: boolean }
): Promise<void> {
  if (isPrivateAiEndpointsAllowed()) return;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ResumeImportError("invalidEndpoint", 400);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ResumeImportError("invalidEndpoint", 400);
  }

  const hostname = parsed.hostname.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname) {
    throw new ResumeImportError("invalidEndpoint", 400);
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new ResumeImportError("invalidEndpoint", 400);
  }

  if (isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new ResumeImportError("invalidEndpoint", 400);
    }
    return;
  }

  if (options?.resolveDns === false) {
    return;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new ResumeImportError("networkError", 502);
  }

  if (!addresses.length) {
    throw new ResumeImportError("invalidEndpoint", 400);
  }

  for (const record of addresses) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new ResumeImportError("invalidEndpoint", 400);
    }
  }
}
