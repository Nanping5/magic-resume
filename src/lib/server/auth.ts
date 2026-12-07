import { randomUUID } from "node:crypto";
import { getDb } from "./db";
import { hashPassword, verifyPassword } from "./password";
import {
  buildAuthCookie,
  buildClearAuthCookie,
  extractTokenFromRequest,
  signJwt,
  verifyJwt,
} from "./jwt";
import { createCaptchaChallenge, verifyAndConsumeCaptcha } from "./captcha";
import { enforceRateLimit, getRateLimitPolicies } from "./rate-limit";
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

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
  Pragma: "no-cache",
};

function jsonNoStore(body: unknown, status = 200, extraHeaders?: Record<string, string>) {
  return Response.json(body, {
    status,
    headers: {
      ...NO_STORE_HEADERS,
      ...extraHeaders,
    },
  });
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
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

export function authenticateRequest(request: Request): { user: PublicUser; token: string } | null {
  const token = extractTokenFromRequest(request);
  if (!token) return null;

  const payload = verifyJwt(token);
  if (!payload) return null;

  const user = getUserById(payload.sub);
  if (!user) return null;

  return { user, token };
}

export function handleCaptchaRequest(request?: Request): Response {
  if (request) {
    const blocked = enforceRateLimit(request, getRateLimitPolicies().captcha);
    if (blocked) return blocked;
  }
  const challenge = createCaptchaChallenge();
  return jsonNoStore({
    captchaId: challenge.captchaId,
    image: challenge.image,
    expiresAt: challenge.expiresAt,
  });
}

export async function handleRegisterRequest(request: Request): Promise<Response> {
  const blocked = enforceRateLimit(request, getRateLimitPolicies().register);
  if (blocked) return blocked;

  const body = await readJsonBody(request);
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
  const passwordHash = hashPassword(password);

  try {
    db.prepare(
      `INSERT INTO users (id, username, username_normalized, password_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(userId, username, normalized, passwordHash, now, now);
  } catch (error) {
    // Handle concurrent unique constraint collision gracefully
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
  const { token, expiresAt, maxAgeSeconds } = signJwt({ sub: user.id, username: user.username });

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

  const body = await readJsonBody(request);
  if (!body) {
    return jsonNoStore({ error: "invalidRequest" }, 400);
  }

  const usernameRaw = typeof body.username === "string" ? body.username.trim() : "";
  const passwordRaw = typeof body.password === "string" ? body.password : "";

  const fieldErrors: Record<string, string> = {};
  if (!usernameRaw) fieldErrors.username = "usernameRequired";
  if (!passwordRaw) fieldErrors.password = "passwordRequired";

  if (Object.keys(fieldErrors).length > 0) {
    const firstCode = Object.values(fieldErrors)[0];
    return jsonNoStore({ error: firstCode, fieldErrors }, 400);
  }

  const normalized = normalizeUsername(usernameRaw);
  const userBlocked = enforceRateLimit(request, policies.loginUser, normalized);
  if (userBlocked) return userBlocked;
  const db = getDb();
  const row = db
    .prepare(
      "SELECT id, username, password_hash, created_at FROM users WHERE username_normalized = ?"
    )
    .get(normalized) as
    | { id: string; username: string; password_hash: string; created_at: string }
    | undefined;

  if (!row || !verifyPassword(passwordRaw, row.password_hash)) {
    return jsonNoStore({ error: "invalidCredentials" }, 401);
  }

  const user: PublicUser = {
    id: row.id,
    username: row.username,
    createdAt: row.created_at,
  };
  const { token, expiresAt, maxAgeSeconds } = signJwt({ sub: user.id, username: user.username });

  return jsonNoStore(
    { user, expiresAt },
    200,
    {
      "Set-Cookie": buildAuthCookie(token, maxAgeSeconds, request),
    }
  );
}

export function handleLogoutRequest(request: Request): Response {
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

  const auth = authenticateRequest(request);
  if (!auth) {
    return jsonNoStore(
      { error: "unauthorized" },
      401,
      {
        "Set-Cookie": buildClearAuthCookie(request),
      }
    );
  }

  return jsonNoStore({ user: auth.user }, 200);
}
