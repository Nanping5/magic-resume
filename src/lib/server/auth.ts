import { randomUUID } from "node:crypto";
import { getDb } from "./db";
import {
  hashPasswordAsync,
  verifyDummyPasswordAsync,
  verifyPasswordAsync,
} from "./password";
import {
  buildAuthCookie,
  buildClearAuthCookie,
  extractTokenFromRequest,
  signJwt,
  verifyJwt,
} from "./jwt";
import { createCaptchaChallenge, verifyAndConsumeCaptcha } from "./captcha";
import {
  enforceRateLimit,
  getClientIp,
  getRateLimitPolicies,
} from "./rate-limit";
import {
  normalizeUsername,
  validateCaptchaInput,
  validateConfirmPassword,
  validatePassword,
  validateUsername,
} from "@/lib/auth-validation";

export interface PublicUser {
  id: string;
  username: string;
  createdAt: string;
}

export interface AuthSuccess {
  user: PublicUser;
  token: string;
  expiresAt: number;
}

const MAX_AUTH_BODY_BYTES = 16 * 1024; // 16 KB
const MAX_LOGIN_PASSWORD_LENGTH = 128;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
  Pragma: "no-cache",
};

function jsonNoStore(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
) {
  return Response.json(body, {
    status,
    headers: {
      ...NO_STORE_HEADERS,
      ...extraHeaders,
    },
  });
}

async function readJsonBody(
  request: Request
): Promise<{ body: Record<string, unknown> | null; tooLarge?: boolean }> {
  const contentLength = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_AUTH_BODY_BYTES) {
    return { body: null, tooLarge: true };
  }

  try {
    if (!request.body) {
      return { body: null };
    }
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    let raw = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_AUTH_BODY_BYTES) {
          await reader.cancel().catch(() => {});
          return { body: null, tooLarge: true };
        }
        raw += decoder.decode(value, { stream: true });
      }
      raw += decoder.decode();
    } finally {
      reader.releaseLock();
    }

    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { body: parsed as Record<string, unknown> };
    }
    return { body: null };
  } catch {
    return { body: null };
  }
}

export function getUserById(id: string): PublicUser | null {
  const db = getDb();
  const row = db
    .prepare("SELECT id, username, created_at FROM users WHERE id = ?")
    .get(id) as { id: string; username: string; created_at: string } | undefined;

  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    createdAt: row.created_at,
  };
}

function getUserAuthRecordById(
  id: string
): { id: string; username: string; created_at: string; token_version: number } | null {
  const db = getDb();
  const row = db
    .prepare(
      "SELECT id, username, created_at, token_version FROM users WHERE id = ?"
    )
    .get(id) as
    | { id: string; username: string; created_at: string; token_version: number }
    | undefined;
  return row ?? null;
}

export function authenticateRequest(
  request: Request
): { user: PublicUser; token: string } | null {
  const token = extractTokenFromRequest(request);
  if (!token) return null;

  const payload = verifyJwt(token);
  if (!payload) return null;

  const row = getUserAuthRecordById(payload.sub);
  if (!row) return null;

  // Enforce server-side token revocation via token_version
  if (payload.ver !== Number(row.token_version ?? 1)) {
    return null;
  }

  return {
    user: {
      id: row.id,
      username: row.username,
      createdAt: row.created_at,
    },
    token,
  };
}

export function createUnauthorizedResponse(): Response {
  return jsonNoStore(
    {
      code: "unauthorized",
      error: "unauthorized",
      message: "Authentication required",
    },
    401
  );
}

export async function handleCaptchaRequest(request?: Request): Promise<Response> {
  if (request) {
    const blocked = enforceRateLimit(request, getRateLimitPolicies().captcha);
    if (blocked) return blocked;
  }
  const challenge = await createCaptchaChallenge();
  return jsonNoStore({
    captchaId: challenge.captchaId,
    image: challenge.image,
    expiresAt: challenge.expiresAt,
  });
}

export async function handleRegisterRequest(request: Request): Promise<Response> {
  const blocked = enforceRateLimit(request, getRateLimitPolicies().register);
  if (blocked) return blocked;

  const { body, tooLarge } = await readJsonBody(request);
  if (tooLarge) {
    return jsonNoStore({ error: "payloadTooLarge" }, 413);
  }
  if (!body) {
    return jsonNoStore({ error: "invalidRequest", message: "Invalid JSON payload" }, 400);
  }

  const fieldErrors: Record<string, string> = {};
  const usernameErr = validateUsername(body.username);
  if (usernameErr) fieldErrors.username = usernameErr;

  const passwordErr = validatePassword(body.password);
  if (passwordErr) fieldErrors.password = passwordErr;

  const confirmErr = validateConfirmPassword(body.password, body.confirmPassword);
  if (confirmErr) fieldErrors.confirmPassword = confirmErr;

  const captchaErr = validateCaptchaInput(body.captchaCode);
  if (captchaErr) fieldErrors.captchaCode = captchaErr;

  if (Object.keys(fieldErrors).length > 0) {
    const firstCode = Object.values(fieldErrors)[0];
    return jsonNoStore({ error: firstCode, fieldErrors }, 400);
  }

  const captchaId = typeof body.captchaId === "string" ? body.captchaId : "";
  const captchaCode = String(body.captchaCode);
  if (!verifyAndConsumeCaptcha(captchaId, captchaCode)) {
    return jsonNoStore(
      {
        error: "captchaInvalid",
        fieldErrors: { captchaCode: "captchaInvalid" },
      },
      400
    );
  }

  const username = String(body.username).trim();
  const normalized = normalizeUsername(username);
  const password = String(body.password);
  const db = getDb();

  const existing = db
    .prepare("SELECT id FROM users WHERE username_normalized = ?")
    .get(normalized);

  if (existing) {
    return jsonNoStore(
      {
        error: "usernameTaken",
        fieldErrors: { username: "usernameTaken" },
      },
      409
    );
  }

  const now = new Date().toISOString();
  const userId = randomUUID();
  const passwordHash = await hashPasswordAsync(password);

  try {
    db.prepare(
      `INSERT INTO users (id, username, username_normalized, password_hash, token_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`
    ).run(userId, username, normalized, passwordHash, now, now);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/UNIQUE constraint failed/i.test(message)) {
      return jsonNoStore(
        {
          error: "usernameTaken",
          fieldErrors: { username: "usernameTaken" },
        },
        409
      );
    }
    throw error;
  }

  const user: PublicUser = { id: userId, username, createdAt: now };
  const { token, expiresAt, maxAgeSeconds } = signJwt({
    sub: user.id,
    username: user.username,
    ver: 1,
  });

  return jsonNoStore(
    { user, expiresAt },
    201,
    {
      "Set-Cookie": buildAuthCookie(token, maxAgeSeconds, request),
    }
  );
}

export async function handleLoginRequest(request: Request): Promise<Response> {
  const policies = getRateLimitPolicies();
  const ipBlocked = enforceRateLimit(request, policies.loginIp);
  if (ipBlocked) return ipBlocked;

  const { body, tooLarge } = await readJsonBody(request);
  if (tooLarge) {
    return jsonNoStore({ error: "payloadTooLarge" }, 413);
  }
  if (!body) {
    return jsonNoStore({ error: "invalidRequest" }, 400);
  }

  const usernameRaw = typeof body.username === "string" ? body.username.trim() : "";
  const passwordRaw = typeof body.password === "string" ? body.password : "";

  const fieldErrors: Record<string, string> = {};
  if (!usernameRaw) fieldErrors.username = "usernameRequired";
  if (!passwordRaw) fieldErrors.password = "passwordRequired";
  if (passwordRaw.length > MAX_LOGIN_PASSWORD_LENGTH) {
    fieldErrors.password = "passwordTooLong";
  }

  if (Object.keys(fieldErrors).length > 0) {
    const firstCode = Object.values(fieldErrors)[0];
    return jsonNoStore({ error: firstCode, fieldErrors }, 400);
  }

  const normalized = normalizeUsername(usernameRaw);
  // Scope per-account login throttle by IP+username so remote attackers cannot lock out known users.
  const userThrottleKey = `${getClientIp(request)}:${normalized}`;
  const userBlocked = enforceRateLimit(request, policies.loginUser, userThrottleKey);
  if (userBlocked) return userBlocked;

  const db = getDb();
  const row = db
    .prepare(
      "SELECT id, username, password_hash, token_version, created_at FROM users WHERE username_normalized = ?"
    )
    .get(normalized) as
    | {
        id: string;
        username: string;
        password_hash: string;
        token_version: number;
        created_at: string;
      }
    | undefined;

  if (!row) {
    // Perform dummy scrypt derivation to equalize response timing for unknown usernames.
    await verifyDummyPasswordAsync(passwordRaw);
    return jsonNoStore({ error: "invalidCredentials" }, 401);
  }

  const passwordValid = await verifyPasswordAsync(passwordRaw, row.password_hash);
  if (!passwordValid) {
    return jsonNoStore({ error: "invalidCredentials" }, 401);
  }

  const user: PublicUser = {
    id: row.id,
    username: row.username,
    createdAt: row.created_at,
  };
  const { token, expiresAt, maxAgeSeconds } = signJwt({
    sub: user.id,
    username: user.username,
    ver: Number(row.token_version ?? 1),
  });

  return jsonNoStore(
    { user, expiresAt },
    200,
    {
      "Set-Cookie": buildAuthCookie(token, maxAgeSeconds, request),
    }
  );
}

export function handleLogoutRequest(request: Request): Response {
  // Revoke active tokens server-side by bumping token_version.
  const auth = authenticateRequest(request);
  if (auth) {
    try {
      const db = getDb();
      db.prepare(
        "UPDATE users SET token_version = token_version + 1, updated_at = ? WHERE id = ?"
      ).run(new Date().toISOString(), auth.user.id);
    } catch (error) {
      console.error("[auth] Failed to bump token_version on logout:", error);
    }
  }

  return jsonNoStore(
    { ok: true },
    200,
    {
      "Set-Cookie": buildClearAuthCookie(request),
    }
  );
}

export function handleMeRequest(request: Request): Response {
  const blocked = enforceRateLimit(request, getRateLimitPolicies().authMe);
  if (blocked) return blocked;

  const hasToken = Boolean(extractTokenFromRequest(request));
  const auth = authenticateRequest(request);
  if (!auth) {
    // Return 200 { user: null } so unauthenticated landing page visits don't emit 401 console noise,
    // while still clearing any stale/revoked auth cookie if one was presented.
    return jsonNoStore(
      { user: null },
      200,
      hasToken ? { "Set-Cookie": buildClearAuthCookie(request) } : undefined
    );
  }

  return jsonNoStore({ user: auth.user }, 200);
}
