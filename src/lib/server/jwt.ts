import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { resolveDatabasePath } from "./db";

export const AUTH_COOKIE_NAME = "nam_resume_token";
const JWT_ISSUER = "nam-resume";
const DEFAULT_EXPIRES_SECONDS = 7 * 24 * 60 * 60; // 7 days

const WEAK_PLACEHOLDER_PATTERNS = [
  /^change[-_ ]?this/i,
  /^replace[-_ ]?me/i,
  /^replace[-_ ]?with/i,
  /^your[-_ ]?jwt[-_ ]?secret/i,
  /^default[-_ ]?secret/i,
  /^secret$/i,
  /^test[-_ ]?secret/i,
  /at-least-32-char/i,
];

const KNOWN_EXAMPLE_SECRETS = new Set([
  "replace-with-a-strong-random-secret-at-least-32-characters",
  "change-this-to-a-long-random-secret-at-least-32-chars",
]);

export interface JwtPayload {
  sub: string;
  username: string;
  ver: number;
  iat: number;
  exp: number;
  iss: string;
}

let cachedFallbackSecret: string | null = null;
let warnedMissingSecret = false;

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLength = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + "=".repeat(padLength), "base64");
}

export function isWeakJwtSecret(secret: string): boolean {
  const trimmed = secret.trim();
  if (trimmed.length < 32) return true;
  if (KNOWN_EXAMPLE_SECRETS.has(trimmed.toLowerCase())) {
    return true;
  }
  if (WEAK_PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return true;
  }
  // Reject trivial single-character or ultra-low-entropy strings
  if (new Set(trimmed).size < 8) return true;
  return false;
}

export function getJwtSecret(): string {
  const envSecret = process.env.JWT_SECRET?.trim();
  const isProd = process.env.NODE_ENV === "production";

  if (envSecret) {
    if (isProd && isWeakJwtSecret(envSecret)) {
      throw new Error(
        "[nam-resume/auth] Refusing to start in production with a weak or placeholder JWT_SECRET. Provide a high-entropy secret of at least 32 characters."
      );
    }
    if (envSecret.length >= 16) {
      return envSecret;
    }
    if (isProd) {
      throw new Error(
        "[nam-resume/auth] JWT_SECRET is too short for production (minimum 32 characters)."
      );
    }
  }

  if (isProd) {
    throw new Error(
      "[nam-resume/auth] JWT_SECRET environment variable must be set in production."
    );
  }

  if (cachedFallbackSecret) {
    return cachedFallbackSecret;
  }

  const dbPath = resolveDatabasePath();
  if (dbPath === ":memory:") {
    cachedFallbackSecret = randomBytes(32).toString("hex");
    return cachedFallbackSecret;
  }

  const secretFile = resolve(dirname(dbPath), ".jwt-secret");
  try {
    if (existsSync(secretFile)) {
      const existing = readFileSync(secretFile, "utf8").trim();
      if (existing.length >= 32) {
        cachedFallbackSecret = existing;
        return cachedFallbackSecret;
      }
    }
    mkdirSync(dirname(secretFile), { recursive: true });
    const generated = randomBytes(32).toString("hex");
    writeFileSync(secretFile, generated, { mode: 0o600 });
    cachedFallbackSecret = generated;
  } catch {
    cachedFallbackSecret = randomBytes(32).toString("hex");
  }

  if (!warnedMissingSecret) {
    warnedMissingSecret = true;
    console.warn(
      "[nam-resume/auth] JWT_SECRET is not set. Using a locally persisted random secret for development."
    );
  }

  return cachedFallbackSecret;
}

export function parseExpiresInSeconds(raw?: string): number {
  const value = (raw ?? process.env.JWT_EXPIRES_IN ?? "").trim();
  if (!value) return DEFAULT_EXPIRES_SECONDS;

  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return seconds > 0 ? seconds : DEFAULT_EXPIRES_SECONDS;
  }

  const match = /^(\d+)\s*([smhd])$/i.exec(value);
  if (!match) return DEFAULT_EXPIRES_SECONDS;

  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multipliers: Record<string, number> = {
    s: 1,
    m: 60,
    h: 3600,
    d: 86400,
  };
  const seconds = amount * (multipliers[unit] || 1);
  return seconds > 0 ? seconds : DEFAULT_EXPIRES_SECONDS;
}

export function signJwt(
  claims: { sub: string; username: string; ver?: number },
  options?: { expiresInSeconds?: number; nowSeconds?: number }
): { token: string; expiresAt: number; maxAgeSeconds: number } {
  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxAgeSeconds = options?.expiresInSeconds ?? parseExpiresInSeconds();
  const exp = nowSeconds + maxAgeSeconds;

  const header = { alg: "HS256", typ: "JWT" };
  const payload: JwtPayload = {
    sub: claims.sub,
    username: claims.username,
    ver: typeof claims.ver === "number" && claims.ver >= 1 ? claims.ver : 1,
    iat: nowSeconds,
    exp,
    iss: JWT_ISSUER,
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const signature = createHmac("sha256", getJwtSecret())
    .update(signingInput)
    .digest();
  const encodedSignature = base64UrlEncode(signature);

  return {
    token: `${signingInput}.${encodedSignature}`,
    expiresAt: exp * 1000,
    maxAgeSeconds,
  };
}

export function verifyJwt(
  token: string,
  options?: { nowSeconds?: number }
): JwtPayload | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  if (!encodedHeader || !encodedPayload || !encodedSignature) return null;

  try {
    const header = JSON.parse(base64UrlDecode(encodedHeader).toString("utf8")) as {
      alg?: string;
      typ?: string;
    };
    if (header.alg !== "HS256" || header.typ !== "JWT") {
      return null;
    }

    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const expectedSignature = createHmac("sha256", getJwtSecret())
      .update(signingInput)
      .digest();
    const actualSignature = base64UrlDecode(encodedSignature);

    if (
      actualSignature.length !== expectedSignature.length ||
      !timingSafeEqual(actualSignature, expectedSignature)
    ) {
      return null;
    }

    const payload = JSON.parse(
      base64UrlDecode(encodedPayload).toString("utf8")
    ) as Partial<JwtPayload>;

    if (
      typeof payload.sub !== "string" ||
      !payload.sub ||
      typeof payload.username !== "string" ||
      !payload.username ||
      typeof payload.exp !== "number" ||
      typeof payload.iat !== "number" ||
      payload.iss !== JWT_ISSUER
    ) {
      return null;
    }

    const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (payload.exp <= nowSeconds) {
      return null;
    }

    return {
      sub: payload.sub,
      username: payload.username,
      ver: typeof payload.ver === "number" ? payload.ver : 1,
      iat: payload.iat,
      exp: payload.exp,
      iss: payload.iss,
    };
  } catch {
    return null;
  }
}

export function parseCookieHeader(cookieHeader: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;

  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  }
  return cookies;
}

export function extractTokenFromRequest(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match?.[1]) {
      return match[1].trim();
    }
  }

  const cookies = parseCookieHeader(request.headers.get("cookie"));
  return cookies[AUTH_COOKIE_NAME] || null;
}

function isTrustProxyEnabled(): boolean {
  const mode = (process.env.TRUST_PROXY ?? "false").trim().toLowerCase();
  return (
    mode === "true" ||
    mode === "1" ||
    mode === "cloudflare" ||
    mode === "reverse-proxy" ||
    mode === "x-real-ip"
  );
}

function shouldUseSecureCookie(request?: Request): boolean {
  const configured = process.env.COOKIE_SECURE?.trim().toLowerCase();
  if (configured === "true") return true;
  if (configured === "false") return false;
  if (!request) return false;
  if (isTrustProxyEnabled()) {
    const forwardedProto = request.headers
      .get("x-forwarded-proto")
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    if (forwardedProto === "https") return true;
    if (forwardedProto === "http") return false;
  }
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function buildAuthCookie(
  token: string,
  maxAgeSeconds: number,
  request?: Request
): string {
  const parts = [
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (shouldUseSecureCookie(request)) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildClearAuthCookie(request?: Request): string {
  const parts = [
    `${AUTH_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (shouldUseSecureCookie(request)) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

/** Reset cached fallback secret (for tests). */
export function resetJwtSecretCache(): void {
  cachedFallbackSecret = null;
}
