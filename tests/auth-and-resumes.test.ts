import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { closeDb } from "../src/lib/server/db";
import { createCaptchaChallenge, verifyAndConsumeCaptcha } from "../src/lib/server/captcha";
import {
  handleCaptchaRequest,
  handleLoginRequest,
  handleLogoutRequest,
  handleMeRequest,
  handleRegisterRequest,
} from "../src/lib/server/auth";
import {
  handleCreateResume,
  handleDeleteResume,
  handleGetResume,
  handleListResumes,
  handleUpdateResume,
} from "../src/lib/server/resumes";
import { resetJwtSecretCache, signJwt, verifyJwt } from "../src/lib/server/jwt";
import {
  consumeRateLimit,
  resetRateLimitsForTesting,
} from "../src/lib/server/rate-limit";

function jsonRequest(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Request {
  return new Request(url, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function extractCookieValue(setCookieHeader: string | null): string {
  assert.ok(setCookieHeader, "expected Set-Cookie header");
  const pair = setCookieHeader.split(";")[0];
  assert.ok(pair.startsWith("nam_resume_token="), "expected nam_resume_token cookie");
  return pair;
}

async function registerTestUser(
  username: string,
  password: string,
  ip = "203.0.113.10"
): Promise<{ user: { id: string; username: string }; cookie: string }> {
  const challenge = await createCaptchaChallenge({ includeCodeForTest: true });
  const response = await handleRegisterRequest(
    jsonRequest(
      "http://localhost:3000/api/auth/register",
      "POST",
      {
        username,
        password,
        confirmPassword: password,
        captchaId: challenge.captchaId,
        captchaCode: challenge._codeForTest!.toLowerCase(),
      },
      { "x-nam-client-ip": ip }
    )
  );
  assert.equal(response.status, 201);
  const cookie = extractCookieValue(response.headers.get("set-cookie"));
  const data = (await response.json()) as { user: { id: string; username: string } };
  return { user: data.user, cookie };
}

beforeEach(() => {
  process.env.DATABASE_PATH = ":memory:";
  process.env.JWT_SECRET = "test-jwt-secret-key-at-least-32-chars-long";
  delete process.env.RATE_LIMIT_DISABLED;
  resetJwtSecretCache();
  closeDb();
});

afterEach(() => {
  closeDb();
  delete process.env.DATABASE_PATH;
  delete process.env.JWT_SECRET;
});

test("captcha generation emits raster PNG without plaintext SVG text, verifies case-insensitively, single-use, and expiry", async () => {
  const now = 1_700_000_000_000;
  const c1 = await createCaptchaChallenge({ nowMs: now, includeCodeForTest: true });
  assert.ok(c1.image.startsWith("data:image/png;base64,"));
  const pngBytes = Buffer.from(c1.image.slice("data:image/png;base64,".length), "base64");
  assert.deepEqual(Array.from(pngBytes.subarray(0, 4)), [0x89, 0x50, 0x4e, 0x47]);
  assert.equal(c1._codeForTest?.length, 4);

  // Case-insensitive success
  assert.equal(
    verifyAndConsumeCaptcha(c1.captchaId, c1._codeForTest!.toLowerCase(), { nowMs: now + 1000 }),
    true
  );
  // Single-use replay fails
  assert.equal(
    verifyAndConsumeCaptcha(c1.captchaId, c1._codeForTest!, { nowMs: now + 2000 }),
    false
  );

  // Expired captcha fails
  const c2 = await createCaptchaChallenge({ nowMs: now, includeCodeForTest: true });
  assert.equal(
    verifyAndConsumeCaptcha(c2.captchaId, c2._codeForTest!, { nowMs: c2.expiresAt + 1 }),
    false
  );
});

test("registration validates fields, uniqueness, captcha, and auto-logs in with JWT", async () => {
  // Missing / invalid fields
  const badResp = await handleRegisterRequest(
    jsonRequest("http://localhost:3000/api/auth/register", "POST", {
      username: "a!",
      password: "123",
      confirmPassword: "456",
      captchaId: "",
      captchaCode: "",
    })
  );
  assert.equal(badResp.status, 400);
  const badBody = (await badResp.json()) as { fieldErrors: Record<string, string> };
  assert.equal(badBody.fieldErrors.username, "usernameInvalid");
  assert.equal(badBody.fieldErrors.password, "passwordWeak");
  assert.equal(badBody.fieldErrors.confirmPassword, "passwordMismatch");
  assert.equal(badBody.fieldErrors.captchaCode, "captchaRequired");

  // Wrong captcha fails
  const cWrong = await createCaptchaChallenge({ includeCodeForTest: true });
  const wrongCaptchaResp = await handleRegisterRequest(
    jsonRequest("http://localhost:3000/api/auth/register", "POST", {
      username: "alice_dev",
      password: "Password123",
      confirmPassword: "Password123",
      captchaId: cWrong.captchaId,
      captchaCode: "ZZZZ",
    })
  );
  assert.equal(wrongCaptchaResp.status, 400);
  assert.equal(((await wrongCaptchaResp.json()) as { error: string }).error, "captchaInvalid");

  // Successful registration auto-logs in
  const { user, cookie } = await registerTestUser("Alice_Dev", "Password123");
  assert.equal(user.username, "Alice_Dev");

  const meResp = handleMeRequest(
    new Request("http://localhost:3000/api/auth/me", {
      headers: { cookie },
    })
  );
  assert.equal(meResp.status, 200);
  const meData = (await meResp.json()) as { user: { id: string; username: string } };
  assert.equal(meData.user.id, user.id);
  assert.equal(meData.user.username, "Alice_Dev");

  // Case-insensitive duplicate username rejected with 409
  const cDup = await createCaptchaChallenge({ includeCodeForTest: true });
  const dupResp = await handleRegisterRequest(
    jsonRequest("http://localhost:3000/api/auth/register", "POST", {
      username: "alice_dev",
      password: "Password123",
      confirmPassword: "Password123",
      captchaId: cDup.captchaId,
      captchaCode: cDup._codeForTest,
    })
  );
  assert.equal(dupResp.status, 409);
  assert.equal(((await dupResp.json()) as { error: string }).error, "usernameTaken");
});

test("login, JWT verification, token expiration, and logout", async () => {
  const { user } = await registerTestUser("bob_user", "SecretPass9");

  // Wrong password fails with 401
  const failLogin = await handleLoginRequest(
    jsonRequest("http://localhost:3000/api/auth/login", "POST", {
      username: "bob_user",
      password: "WrongPassword9",
    })
  );
  assert.equal(failLogin.status, 401);

  // Valid login succeeds and sets HttpOnly cookie
  const okLogin = await handleLoginRequest(
    jsonRequest("http://localhost:3000/api/auth/login", "POST", {
      username: "BOB_USER",
      password: "SecretPass9",
    })
  );
  assert.equal(okLogin.status, 200);
  const setCookie = okLogin.headers.get("set-cookie");
  assert.ok(setCookie?.includes("HttpOnly"));
  assert.ok(setCookie?.includes("SameSite=Lax"));

  // Tampered or expired JWT rejected
  const nowSec = 1_700_000_000;
  const { token } = signJwt(
    { sub: user.id, username: user.username },
    { nowSeconds: nowSec, expiresInSeconds: 60 }
  );
  assert.equal(verifyJwt(token, { nowSeconds: nowSec + 30 })?.sub, user.id);
  assert.equal(verifyJwt(token, { nowSeconds: nowSec + 61 }), null);
  assert.equal(verifyJwt(`${token}tampered`, { nowSeconds: nowSec + 10 }), null);

  // Logout clears cookie
  const logoutResp = handleLogoutRequest(
    new Request("http://localhost:3000/api/auth/logout", { method: "POST" })
  );
  assert.equal(logoutResp.status, 200);
  assert.ok(logoutResp.headers.get("set-cookie")?.includes("Max-Age=0"));
});

test("cloud resume CRUD enforces strict per-user isolation", async () => {
  // Unauthenticated access rejected
  const anonList = handleListResumes(new Request("http://localhost:3000/api/resumes"));
  assert.equal(anonList.status, 401);

  const userA = await registerTestUser("user_alpha", "AlphaPass1", "198.51.100.1");
  const userB = await registerTestUser("user_beta", "BetaPass2", "198.51.100.2");

  // User A creates a resume
  const createResp = await handleCreateResume(
    jsonRequest(
      "http://localhost:3000/api/resumes",
      "POST",
      {
        id: "resume-a-1",
        title: "Alpha Frontend Engineer",
        templateId: "classic",
        basic: { name: "Alpha" },
      },
      { cookie: userA.cookie }
    )
  );
  assert.equal(createResp.status, 201);

  // User A sees their resume; User B sees empty list
  const listA = await handleListResumes(
    new Request("http://localhost:3000/api/resumes", { headers: { cookie: userA.cookie } })
  ).json();
  assert.equal((listA as { resumes: unknown[] }).resumes.length, 1);

  const listB = await handleListResumes(
    new Request("http://localhost:3000/api/resumes", { headers: { cookie: userB.cookie } })
  ).json();
  assert.equal((listB as { resumes: unknown[] }).resumes.length, 0);

  // User B cannot GET, PUT, POST(same id), or DELETE User A's resume
  const getB = handleGetResume(
    new Request("http://localhost:3000/api/resumes/resume-a-1", {
      headers: { cookie: userB.cookie },
    }),
    "resume-a-1"
  );
  assert.equal(getB.status, 404);

  const putB = await handleUpdateResume(
    jsonRequest(
      "http://localhost:3000/api/resumes/resume-a-1",
      "PUT",
      { id: "resume-a-1", title: "Hacked Title" },
      { cookie: userB.cookie }
    ),
    "resume-a-1"
  );
  assert.equal(putB.status, 404);

  // Cross-user POST with User A's ID must NOT leak 403 existence or touch User A's record:
  // server allocates a fresh UUID for User B instead.
  const postBCollision = await handleCreateResume(
    jsonRequest(
      "http://localhost:3000/api/resumes",
      "POST",
      { id: "resume-a-1", title: "Collision Attempt" },
      { cookie: userB.cookie }
    )
  );
  assert.equal(postBCollision.status, 201);
  const postBBody = (await postBCollision.json()) as { resume: { id: string } };
  assert.notEqual(postBBody.resume.id, "resume-a-1");

  const delB = handleDeleteResume(
    new Request("http://localhost:3000/api/resumes/resume-a-1", {
      method: "DELETE",
      headers: { cookie: userB.cookie },
    }),
    "resume-a-1"
  );
  assert.equal(delB.status, 404);

  // User A's resume is completely untouched and can be updated & deleted by User A
  const getA = await handleGetResume(
    new Request("http://localhost:3000/api/resumes/resume-a-1", {
      headers: { cookie: userA.cookie },
    }),
    "resume-a-1"
  ).json();
  assert.equal((getA as { resume: { title: string } }).resume.title, "Alpha Frontend Engineer");

  const putA = await handleUpdateResume(
    jsonRequest(
      "http://localhost:3000/api/resumes/resume-a-1",
      "PUT",
      { id: "resume-a-1", title: "Alpha Senior Engineer" },
      { cookie: userA.cookie }
    ),
    "resume-a-1"
  );
  assert.equal(putA.status, 200);
  assert.equal(
    ((await putA.json()) as { resume: { title: string } }).resume.title,
    "Alpha Senior Engineer"
  );

  const delA = handleDeleteResume(
    new Request("http://localhost:3000/api/resumes/resume-a-1", {
      method: "DELETE",
      headers: { cookie: userA.cookie },
    }),
    "resume-a-1"
  );
  assert.equal(delA.status, 200);

  const afterDel = await handleListResumes(
    new Request("http://localhost:3000/api/resumes", { headers: { cookie: userA.cookie } })
  ).json();
  assert.equal((afterDel as { resumes: unknown[] }).resumes.length, 0);
});

test("rate limiting enforces window thresholds, resets after expiry, and blocks abusive traffic", async () => {
  const policy = { name: "test:bucket", limit: 3, windowMs: 10_000 };
  const t0 = 1_700_000_000_000;

  assert.equal(consumeRateLimit("ip-1", policy, { nowMs: t0 }).allowed, true);
  assert.equal(consumeRateLimit("ip-1", policy, { nowMs: t0 + 100 }).allowed, true);
  assert.equal(consumeRateLimit("ip-1", policy, { nowMs: t0 + 200 }).allowed, true);

  const blocked = consumeRateLimit("ip-1", policy, { nowMs: t0 + 300 });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.ok(blocked.retryAfterSeconds >= 9);

  // Different IP is unaffected
  assert.equal(consumeRateLimit("ip-2", policy, { nowMs: t0 + 300 }).allowed, true);

  // Window resets cleanly after expiry
  const afterWindow = consumeRateLimit("ip-1", policy, { nowMs: t0 + 10_001 });
  assert.equal(afterWindow.allowed, true);
  assert.equal(afterWindow.remaining, 2);

  // HTTP-level captcha rate limit returns 429 with Retry-After
  resetRateLimitsForTesting();
  process.env.RATE_LIMIT_CAPTCHA_MAX = "2";
  try {
    const req1 = new Request("http://localhost:3000/api/auth/captcha", {
      headers: { "x-nam-client-ip": "192.0.2.55" },
    });
    assert.equal((await handleCaptchaRequest(req1)).status, 200);
    assert.equal((await handleCaptchaRequest(req1)).status, 200);
    const limited = await handleCaptchaRequest(req1);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) >= 1);
    assert.equal(((await limited.json()) as { error: string }).error, "tooManyRequests");
  } finally {
    delete process.env.RATE_LIMIT_CAPTCHA_MAX;
  }
});
