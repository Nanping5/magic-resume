import { getDb } from "./db";

export const INTERNAL_CLIENT_IP_HEADER = "x-nam-client-ip";

export interface RateLimitPolicy {
  name: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getRateLimitPolicies() {
  return {
    captcha: {
      name: "auth:captcha",
      limit: readPositiveIntEnv("RATE_LIMIT_CAPTCHA_MAX", 30),
      windowMs: readPositiveIntEnv("RATE_LIMIT_CAPTCHA_WINDOW_MS", 60 * 1000),
    },
    register: {
      name: "auth:register",
      limit: readPositiveIntEnv("RATE_LIMIT_REGISTER_MAX", 10),
      windowMs: readPositiveIntEnv("RATE_LIMIT_REGISTER_WINDOW_MS", 15 * 60 * 1000),
    },
    loginIp: {
      name: "auth:login:ip",
      limit: readPositiveIntEnv("RATE_LIMIT_LOGIN_IP_MAX", 15),
      windowMs: readPositiveIntEnv("RATE_LIMIT_LOGIN_WINDOW_MS", 15 * 60 * 1000),
    },
    loginUser: {
      name: "auth:login:user",
      limit: readPositiveIntEnv("RATE_LIMIT_LOGIN_USER_MAX", 10),
      windowMs: readPositiveIntEnv("RATE_LIMIT_LOGIN_WINDOW_MS", 15 * 60 * 1000),
    },
    authMe: {
      name: "auth:me",
      limit: readPositiveIntEnv("RATE_LIMIT_AUTH_ME_MAX", 120),
      windowMs: 60 * 1000,
    },
    resumeRead: {
      name: "resumes:read",
      limit: readPositiveIntEnv("RATE_LIMIT_RESUME_READ_MAX", 120),
      windowMs: 60 * 1000,
    },
    resumeWrite: {
      name: "resumes:write",
      limit: readPositiveIntEnv("RATE_LIMIT_RESUME_WRITE_MAX", 60),
      windowMs: 60 * 1000,
    },
    ai: {
      name: "api:ai",
      limit: readPositiveIntEnv("RATE_LIMIT_AI_MAX", 30),
      windowMs: readPositiveIntEnv("RATE_LIMIT_AI_WINDOW_MS", 60 * 1000),
    },
    pdfExport: {
      name: "api:pdf-export",
      limit: readPositiveIntEnv("RATE_LIMIT_PDF_EXPORT_MAX", 20),
      windowMs: readPositiveIntEnv("RATE_LIMIT_PDF_EXPORT_WINDOW_MS", 60 * 1000),
    },
    imageProxy: {
      name: "api:image-proxy",
      limit: readPositiveIntEnv("RATE_LIMIT_IMAGE_PROXY_MAX", 60),
      windowMs: readPositiveIntEnv("RATE_LIMIT_IMAGE_PROXY_WINDOW_MS", 60 * 1000),
    },
    schoolLogos: {
      name: "api:school-logos",
      limit: readPositiveIntEnv("RATE_LIMIT_SCHOOL_LOGOS_MAX", 60),
      windowMs: readPositiveIntEnv("RATE_LIMIT_SCHOOL_LOGOS_WINDOW_MS", 60 * 1000),
    },
    mineru: {
      name: "api:mineru",
      limit: readPositiveIntEnv("RATE_LIMIT_MINERU_MAX", 6),
      windowMs: readPositiveIntEnv("RATE_LIMIT_MINERU_WINDOW_MS", 60 * 1000),
    },
  } satisfies Record<string, RateLimitPolicy>;
}

function sanitizeKeySegment(raw: string): string {
  const cleaned = raw.trim().replace(/^::ffff:/i, "").replace(/[^a-zA-Z0-9.:_-]/g, "");
  return cleaned.slice(0, 64) || "unknown";
}

/**
 * Resolves the client IP safely.
 * TRUST_PROXY defaults to "false" so spoofed headers (CF-Connecting-IP / X-Forwarded-For / X-Real-IP)
 * cannot bypass IP rate limiting when deployed directly or behind a standard port mapping.
 *
 * Supported TRUST_PROXY values:
 * - "" / "false" (default): uses server-injected socket remoteAddress (`x-nam-client-ip`).
 * - "cloudflare": trusts `cf-connecting-ip`, falling back to server socket IP.
 * - "true" / "reverse-proxy" / "1": prefers the trusted hop in `x-forwarded-for` (controlled by
 *   `TRUST_PROXY_HOPS`, default 1 = rightmost proxy-appended hop) so spoofed `x-real-ip` headers
 *   cannot bypass rate limits when the proxy only appends XFF; falls back to `x-real-ip`, then socket IP.
 * - "x-real-ip": explicitly trusts `x-real-ip` (use only when reverse proxy overwrites X-Real-IP).
 */
export function getClientIp(request: Request): string {
  const mode = (process.env.TRUST_PROXY ?? "false").trim().toLowerCase();

  if (mode === "cloudflare") {
    const cfIp = request.headers.get("cf-connecting-ip");
    if (cfIp?.trim()) return sanitizeKeySegment(cfIp);
  } else if (mode === "x-real-ip") {
    const realIp = request.headers.get("x-real-ip");
    if (realIp?.trim()) return sanitizeKeySegment(realIp);
  } else if (mode === "true" || mode === "reverse-proxy" || mode === "1") {
    const forwarded = request.headers.get("x-forwarded-for");
    if (forwarded?.trim()) {
      const hops = forwarded
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      if (hops.length > 0) {
        const trustHops = Math.min(10, readPositiveIntEnv("TRUST_PROXY_HOPS", 1));
        const index = Math.max(0, hops.length - trustHops);
        const picked = hops[index];
        if (picked) return sanitizeKeySegment(picked);
      }
    }

    const realIp = request.headers.get("x-real-ip");
    if (realIp?.trim()) return sanitizeKeySegment(realIp);
  }

  const socketIp = request.headers.get(INTERNAL_CLIENT_IP_HEADER);
  if (socketIp?.trim()) {
    return sanitizeKeySegment(socketIp);
  }

  return "local";
}

let writeCounter = 0;

export function consumeRateLimit(
  bucketKey: string,
  policy: RateLimitPolicy,
  options?: { nowMs?: number }
): RateLimitResult {
  const now = options?.nowMs ?? Date.now();

  if (process.env.RATE_LIMIT_DISABLED === "true") {
    return {
      allowed: true,
      limit: policy.limit,
      remaining: policy.limit,
      resetAt: now + policy.windowMs,
      retryAfterSeconds: 0,
    };
  }

  const db = getDb();
  const nextResetAt = now + policy.windowMs;
  const fullKey = `${policy.name}:${bucketKey}`;

  writeCounter += 1;
  if (writeCounter % 50 === 0) {
    db.prepare("DELETE FROM rate_limits WHERE reset_at <= ?").run(now);
  }

  const row = db
    .prepare(
      `INSERT INTO rate_limits (bucket_key, count, reset_at)
       VALUES (?, 1, ?)
       ON CONFLICT(bucket_key) DO UPDATE SET
         count = CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at <= ? THEN ? ELSE rate_limits.reset_at END
       RETURNING count, reset_at`
    )
    .get(fullKey, nextResetAt, now, now, nextResetAt) as {
    count: number;
    reset_at: number;
  };

  const count = Number(row.count);
  const resetAt = Number(row.reset_at);
  const allowed = count <= policy.limit;
  const remaining = Math.max(0, policy.limit - count);
  const retryAfterSeconds = allowed
    ? 0
    : Math.max(1, Math.ceil((resetAt - now) / 1000));

  return {
    allowed,
    limit: policy.limit,
    remaining,
    resetAt,
    retryAfterSeconds,
  };
}

export function buildRateLimitHeaders(result: RateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Remaining": String(result.remaining),
    "X-RateLimit-Reset": String(Math.ceil(result.resetAt / 1000)),
  };
  if (!result.allowed) {
    headers["Retry-After"] = String(result.retryAfterSeconds);
  }
  return headers;
}

export function createRateLimitResponse(result: RateLimitResult): Response {
  return Response.json(
    {
      error: "tooManyRequests",
      retryAfter: result.retryAfterSeconds,
    },
    {
      status: 429,
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate",
        Pragma: "no-cache",
        ...buildRateLimitHeaders(result),
      },
    }
  );
}

export function enforceRateLimit(
  request: Request,
  policy: RateLimitPolicy,
  subjectKey?: string
): Response | null {
  const key = subjectKey ? sanitizeKeySegment(subjectKey) : getClientIp(request);
  const result = consumeRateLimit(key, policy);
  if (!result.allowed) {
    return createRateLimitResponse(result);
  }
  return null;
}

export function resetRateLimitsForTesting(): void {
  const db = getDb();
  db.prepare("DELETE FROM rate_limits").run();
}
