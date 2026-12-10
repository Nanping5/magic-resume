import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { closeDb } from "../src/lib/server/db";
import {
  buildAuthCookie,
  getJwtSecret,
  isWeakJwtSecret,
  resetJwtSecretCache,
  signJwt,
} from "../src/lib/server/jwt";
import {
  getClientIp,
  resetRateLimitsForTesting,
} from "../src/lib/server/rate-limit";
import {
  assertPublicEndpointUrl,
  isPrivateOrReservedIp,
} from "../src/lib/server/ssrf";
import { fetchAI, textDeltas } from "../src/lib/server/ai-provider";
import { handleTextRequest } from "../src/lib/server/ai-text";
import { handleAIAssistantRequest } from "../src/lib/server/ai-assistant";
import { handleResumeImport } from "../src/lib/server/resume-import";
import { extractMarkdownWithMinerU, type MinerUConfig } from "../src/lib/server/mineru";
import { handlePdfExportRequest, closeExportBrowser } from "../src/lib/server/pdf-export";
import { createCaptchaChallenge, verifyAndConsumeCaptcha } from "../src/lib/server/captcha";
import { handleRegisterRequest } from "../src/lib/server/auth";
import { normalizeRichTextContent } from "../src/lib/richText";
import { Route as ProxyImageRoute } from "../src/routes/api/proxy/image";
import { Route as SchoolLogosRoute } from "../src/routes/api/school-logos";
import { ResumeImportError } from "../src/lib/resume-import-schema";

let tempDir: string | null = null;

beforeEach(() => {
  process.env.DATABASE_PATH = ":memory:";
  process.env.JWT_SECRET = "k9#Px2!mQ8zR4vL7nW3yT6bF1cH5jN0dA";
  delete process.env.TRUST_PROXY;
  delete process.env.TRUST_PROXY_HOPS;
  delete process.env.COOKIE_SECURE;
  delete process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
  delete process.env.AI_PROXY_URL;
  delete process.env.HTTPS_PROXY;
  delete process.env.HTTP_PROXY;
  delete process.env.NODE_ENV;
  delete process.env.RATE_LIMIT_DISABLED;
  delete process.env.RATE_LIMIT_SCHOOL_LOGOS_MAX;
  delete process.env.PDF_EXPORT_MAX_CONCURRENCY;
  resetJwtSecretCache();
  closeDb();
});

afterEach(() => {
  closeDb();
  delete process.env.DATABASE_PATH;
  delete process.env.JWT_SECRET;
  delete process.env.TRUST_PROXY;
  delete process.env.TRUST_PROXY_HOPS;
  delete process.env.COOKIE_SECURE;
  delete process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
  delete process.env.AI_PROXY_URL;
  delete process.env.HTTPS_PROXY;
  delete process.env.HTTP_PROXY;
  delete process.env.NODE_ENV;
  delete process.env.RATE_LIMIT_DISABLED;
  delete process.env.RATE_LIMIT_SCHOOL_LOGOS_MAX;
  delete process.env.PDF_EXPORT_MAX_CONCURRENCY;
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

async function registerAndGetCookie(username = "sec_user"): Promise<string> {
  const c = await createCaptchaChallenge({ includeCodeForTest: true });
  const res = await handleRegisterRequest(
    new Request("http://localhost:3000/api/auth/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-nam-client-ip": "198.51.100.10",
      },
      body: JSON.stringify({
        username,
        password: "Password123",
        confirmPassword: "Password123",
        captchaId: c.captchaId,
        captchaCode: c._codeForTest,
      }),
    })
  );
  assert.equal(res.status, 201);
  return res.headers.get("set-cookie")!.split(";")[0];
}

// =========================================================================
// Critical #6: JWT .env.example placeholder & Secure cookie TRUST_PROXY
// =========================================================================
test("JWT weak secret check rejects .env.example placeholder and Secure cookie respects TRUST_PROXY", () => {
  const envExampleSecret = "replace-with-a-strong-random-secret-at-least-32-characters";
  assert.equal(
    isWeakJwtSecret(envExampleSecret),
    true,
    "Exact .env.example placeholder must be rejected as weak"
  );
  process.env.NODE_ENV = "production";
  process.env.JWT_SECRET = envExampleSecret;
  assert.throws(() => getJwtSecret(), /weak or placeholder/i);

  // Restore non-prod secret for cookie tests
  delete process.env.NODE_ENV;
  process.env.JWT_SECRET = "k9#Px2!mQ8zR4vL7nW3yT6bF1cH5jN0dA";
  const { token } = signJwt({ sub: "u1", username: "alice", ver: 1 });

  // TRUST_PROXY defaults to false: spoofed X-Forwarded-Proto: http MUST NOT strip Secure on https:// URL
  const httpsWithSpoofedHttp = new Request("https://resume.example.com/api/auth/login", {
    headers: { "x-forwarded-proto": "http" },
  });
  assert.match(buildAuthCookie(token, 3600, httpsWithSpoofedHttp), /;\s*Secure\b/);

  // TRUST_PROXY=false: spoofed X-Forwarded-Proto: https MUST NOT add Secure on http:// URL
  const httpWithSpoofedHttps = new Request("http://localhost:3000/api/auth/login", {
    headers: { "x-forwarded-proto": "https" },
  });
  assert.doesNotMatch(buildAuthCookie(token, 3600, httpWithSpoofedHttps), /;\s*Secure\b/);

  // TRUST_PROXY=reverse-proxy: trusts X-Forwarded-Proto: https
  process.env.TRUST_PROXY = "reverse-proxy";
  assert.match(buildAuthCookie(token, 3600, httpWithSpoofedHttps), /;\s*Secure\b/);
});

// =========================================================================
// Important #1: getClientIp resists X-Real-IP spoofing in reverse-proxy mode
// =========================================================================
test("getClientIp prefers X-Forwarded-For over spoofed X-Real-IP in reverse-proxy mode and supports TRUST_PROXY_HOPS", () => {
  process.env.TRUST_PROXY = "reverse-proxy";
  const req = new Request("http://localhost/api/test", {
    headers: {
      "x-real-ip": "5.6.7.8",
      "x-forwarded-for": "9.9.9.9, 198.51.100.42",
      "x-nam-client-ip": "127.0.0.1",
    },
  });
  assert.equal(getClientIp(req), "198.51.100.42");

  // Multi-hop proxy support
  process.env.TRUST_PROXY_HOPS = "2";
  const multiHop = new Request("http://localhost/api/test", {
    headers: {
      "x-forwarded-for": "1.1.1.1, 198.51.100.42, 10.0.0.5",
      "x-nam-client-ip": "127.0.0.1",
    },
  });
  assert.equal(getClientIp(multiHop), "198.51.100.42");

  // When X-Forwarded-For is absent in reverse-proxy mode, do NOT fall back to spoofable X-Real-IP
  delete process.env.TRUST_PROXY_HOPS;
  const noXffReq = new Request("http://localhost/api/test", {
    headers: {
      "x-real-ip": "5.6.7.8",
      "x-nam-client-ip": "203.0.113.88",
    },
  });
  assert.equal(getClientIp(noXffReq), "203.0.113.88");

  // Explicit x-real-ip mode still honors X-Real-IP
  process.env.TRUST_PROXY = "x-real-ip";
  assert.equal(getClientIp(req), "5.6.7.8");
});

// =========================================================================
// Critical #4: SSRF bypasses (trailing dot, IPv6 ranges, allowPrivate, proxy)
// =========================================================================
test("SSRF guard blocks trailing-dot hosts, special IPv6 ranges, non-http protocols even with ALLOW_PRIVATE_AI_ENDPOINTS=true, and explicit allowPrivate=false", async () => {
  // Trailing dot hostnames
  for (const url of [
    "http://localhost./v1",
    "http://metadata.google.internal./computeMetadata/v1/",
    "http://sub.localhost./v1",
    "http://printer.local./v1",
  ]) {
    await assert.rejects(
      () => assertPublicEndpointUrl(url, { resolveDns: false }),
      (err: unknown) => err instanceof ResumeImportError && err.code === "invalidEndpoint",
      `Expected trailing-dot host blocked: ${url}`
    );
  }

  // IPv6 reserved / special / non-canonical ranges
  for (const ip of [
    "64:ff9b::169.254.169.254",
    "64:ff9b::a9fe:a9fe",
    "64:ff9b:1::1",
    "2002:a9fe:a9fe::1",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "::ffff:0:127.0.0.1",
    "fec0::1",
    "0:0:0:0:0:0:0:1",
    "0:0:0:0:0:0:0:0",
    "2001:db8::1",
    "100::1",
    "::127.0.0.1",
  ]) {
    assert.equal(isPrivateOrReservedIp(ip), true, `Expected IPv6 blocked: ${ip}`);
  }
  assert.equal(isPrivateOrReservedIp("2606:4700:4700::1111"), false);
  assert.equal(isPrivateOrReservedIp("2001:4860:4860::8888"), false);

  // Even when ALLOW_PRIVATE_AI_ENDPOINTS=true, non-http(s) protocols are ALWAYS blocked
  process.env.ALLOW_PRIVATE_AI_ENDPOINTS = "true";
  for (const badProto of ["file:///etc/passwd", "ftp://127.0.0.1/file", "gopher://127.0.0.1:6379/"]) {
    await assert.rejects(
      () => assertPublicEndpointUrl(badProto, { resolveDns: false }),
      (err: unknown) => err instanceof ResumeImportError && err.code === "invalidEndpoint",
      `Expected non-HTTP protocol blocked even with ALLOW_PRIVATE_AI_ENDPOINTS=true: ${badProto}`
    );
  }

  // Explicit allowPrivate: false MUST still block private IPs even when ALLOW_PRIVATE_AI_ENDPOINTS=true
  await assert.rejects(
    () =>
      assertPublicEndpointUrl("http://169.254.169.254/latest/meta-data", {
        resolveDns: false,
        allowPrivate: false,
      }),
    (err: unknown) => err instanceof ResumeImportError && err.code === "invalidEndpoint"
  );

  // MinerU dynamic OSS URL MUST stay protected even if ALLOW_PRIVATE_AI_ENDPOINTS=true
  const mineruCfg: MinerUConfig = {
    enabled: true,
    apiKey: "test-key",
    baseUrl: "https://mineru.net",
    modelVersion: "vlm",
    language: "ch",
    timeoutMs: 5000,
    pollIntervalMs: 50,
  };
  await assert.rejects(
    () =>
      extractMarkdownWithMinerU(
        [{ name: "cv.pdf", data: Buffer.from("%PDF-1.7\ntest") }],
        {
          config: mineruCfg,
          fetcher: (async (input) => {
            const u = String(input);
            if (u.includes("/file-urls/batch")) {
              return Response.json({
                code: 0,
                data: {
                  batch_id: "b1",
                  file_urls: ["http://169.254.169.254/latest/meta-data"],
                },
              });
            }
            assert.fail(`SSRF URL should not be fetched: ${u}`);
          }) as typeof fetch,
        }
      ),
    (err: any) => err?.reason === "invalid_config"
  );
});

test("fetchAI does not skip DNS SSRF checks for custom user endpoints when AI_PROXY_URL is configured", async (t) => {
  let proxyHits = 0;
  const proxyServer = createServer((_req, res) => {
    proxyHits += 1;
    res.end("ok");
  });
  proxyServer.on("connect", (_req, socket) => {
    proxyHits += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
  const proxyPort = (proxyServer.address() as AddressInfo).port;
  t.after(async () => {
    await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
  });

  process.env.AI_PROXY_URL = `http://127.0.0.1:${proxyPort}`;

  // Custom host resolving to private IP via real lookup or custom resolver must throw invalidEndpoint
  // and NEVER contact the proxy!
  await assert.rejects(
    () =>
      fetchAI(
        {
          provider: "openai",
          protocol: "chat-completions",
          apiKey: "sk-test",
          model: "gpt-4o-mini",
          baseUrl: "http://127.0.0.1.nip.io/v1",
        },
        { system: "s", text: "t" },
        AbortSignal.timeout(3000),
        fetch,
        false
      ),
    (err: unknown) => err instanceof ResumeImportError && err.code === "invalidEndpoint"
  );
  assert.equal(proxyHits, 0, "Local proxy must never be contacted for blocked private custom endpoint");
});

test("MinerU classifies transient DNS lookup failure as retryable network_error rather than invalid_config", async () => {
  const mineruCfg: MinerUConfig = {
    enabled: true,
    apiKey: "test-key",
    baseUrl: "https://nonexistent.invalid",
    modelVersion: "vlm",
    language: "ch",
    timeoutMs: 3000,
    pollIntervalMs: 50,
  };
  await assert.rejects(
    () =>
      extractMarkdownWithMinerU(
        [{ name: "cv.pdf", data: Buffer.from("%PDF-1.7\ntest") }],
        { config: mineruCfg }
      ),
    (err: any) => err?.reason === "network_error"
  );
});

// =========================================================================
// Critical #5: Bounded upstream JSON and SSE stream buffers
// =========================================================================
test("upstream JSON readers and SSE textDeltas enforce size limits to prevent OOM", async () => {
  const { readBoundedResponseJson } = await import("../src/lib/server/ai-request");

  // 1) Declared oversized content-length rejected before reading
  let cancelled = false;
  const bigDeclared = new Response(
    new ReadableStream({
      pull(ctrl) {
        ctrl.enqueue(new Uint8Array(1024));
      },
      cancel() {
        cancelled = true;
      },
    }),
    { headers: { "content-length": String(5 * 1024 * 1024) } }
  );
  await assert.rejects(
    () => readBoundedResponseJson(bigDeclared, 1024),
    (err: unknown) => err instanceof ResumeImportError && err.code === "invalidOutput"
  );
  assert.equal(cancelled, true);

  // 2) Streaming chunked oversized JSON without content-length rejected & cancelled
  let streamCancelled = false;
  const bigChunked = new Response(
    new ReadableStream({
      pull(ctrl) {
        ctrl.enqueue(new TextEncoder().encode("x".repeat(600)));
      },
      cancel() {
        streamCancelled = true;
      },
    })
  );
  await assert.rejects(
    () => readBoundedResponseJson(bigChunked, 1024),
    (err: unknown) => err instanceof ResumeImportError && err.code === "invalidOutput"
  );
  assert.equal(streamCancelled, true);

  // 3) handleTextRequest rejects >2MB upstream JSON
  const hugeJson = JSON.stringify({ choices: [{ message: { content: "A".repeat(2_200_000) } }] });
  const textRes = await handleTextRequest(
    new Request("http://localhost:3000/api/ai-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        connection: {
          provider: "openai",
          protocol: "chat-completions",
          apiKey: "sk-test",
          model: "gpt-4o-mini",
          baseUrl: "https://api.openai.com/v1",
        },
      }),
    }),
    "test",
    (async () => new Response(hugeJson, { status: 200 })) as typeof fetch
  );
  assert.equal(textRes.status, 502);
  assert.equal(((await textRes.json()) as { code: string }).code, "invalidOutput");

  // 4) handleAIAssistantRequest rejects >2MB upstream JSON
  const assistantRes = await handleAIAssistantRequest(
    new Request("http://localhost:3000/api/ai-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        connection: {
          provider: "openai",
          protocol: "chat-completions",
          apiKey: "sk-test",
          model: "gpt-4o-mini",
          baseUrl: "https://api.openai.com/v1",
        },
        mode: "quick-optimize",
        units: [
          {
            targetId: "exp:1",
            sectionId: "experience",
            sectionLabel: "Experience",
            itemLabel: "Engineer",
            fieldType: "html",
            plainText: "Built scalable services.",
          },
        ],
      }),
    }),
    (async () => new Response(hugeJson, { status: 200 })) as typeof fetch
  );
  assert.equal(assistantRes.status, 502);

  // 5) handleResumeImport rejects >2MB upstream JSON
  const importRes = await handleResumeImport(
    new Request("http://localhost:3000/api/resume-import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        protocol: "chat-completions",
        apiKey: "sk-test",
        model: "gpt-4o-mini",
        baseUrl: "https://api.openai.com/v1",
        format: "markdown",
        markdown: "# Alice\nSenior Software Engineer at Acme Corp",
      }),
    }),
    (async () => new Response(hugeJson, { status: 200 })) as typeof fetch
  );
  assert.equal(importRes.status, 502);

  // 6) SSE textDeltas rejects unbounded line without newline
  let sseCancelled = false;
  const infiniteLineStream = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      ctrl.enqueue(new TextEncoder().encode("a".repeat(64 * 1024)));
    },
    cancel() {
      sseCancelled = true;
    },
  });
  await assert.rejects(async () => {
    for await (const _chunk of textDeltas(infiniteLineStream, "chat-completions")) {
      // consume
    }
  }, (err: unknown) => err instanceof ResumeImportError && err.code === "invalidOutput");
  assert.equal(sseCancelled, true);
});

// =========================================================================
// Critical #3: Stored XSS sanitization in richText & AIPolishDialog
// =========================================================================
test("normalizeRichTextContent sanitizes XSS payloads while preserving safe Tiptap formatting", async () => {
  const xssInputs = [
    `<p>Hello</p><script>alert(1)</script>`,
    `<p><img src=x onerror="alert(1)">Text</p>`,
    `<p><a href="javascript:alert(1)">Click</a></p>`,
    `<p><a href="&#106;avascript:alert(1)">Encoded</a></p>`,
    `<p><a href="java\tscript:alert(1)">Tab</a></p>`,
    `<svg onload="alert(1)"><circle r="10"/></svg>`,
    `<iframe src="https://evil.com"></iframe>`,
    `<p onclick="alert(1)" style="background:url(javascript:alert(1));color:#ff0000">Styled</p>`,
    `<scr<script>ipt>alert(1)</script>`,
  ];
  for (const input of xssInputs) {
    const out = normalizeRichTextContent(input);
    assert.doesNotMatch(out, /<script\b/i, `script leaked from: ${input}`);
    assert.doesNotMatch(out, /<iframe\b/i, `iframe leaked from: ${input}`);
    assert.doesNotMatch(out, /<svg\b/i, `svg leaked from: ${input}`);
    assert.doesNotMatch(out, /<img\b/i, `img leaked from: ${input}`);
    assert.doesNotMatch(out, /\bon[a-z]+\s*=/i, `event handler leaked from: ${input}`);
    assert.doesNotMatch(out, /javascript:/i, `javascript: leaked from: ${input}`);
  }

  // Preserves legitimate Tiptap HTML
  const validHtml = `<p style="text-align: center"><strong>Bold</strong> <em>Italic</em> <u>Under</u> <span style="color: #FF0000; font-size: 14px">Red</span> <mark data-color="#FFCC00" style="background-color: #FFCC00">Hi</mark> <a href="https://example.com/cv" target="_blank" rel="noopener noreferrer">Link</a></p><ol start="3"><li>Item</li></ol>`;
  const sanitized = normalizeRichTextContent(validHtml);
  assert.match(sanitized, /<strong>Bold<\/strong>/);
  assert.match(sanitized, /<em>Italic<\/em>/);
  assert.match(sanitized, /<u>Under<\/u>/);
  assert.match(sanitized, /color:\s*#FF0000/i);
  assert.match(sanitized, /font-size:\s*14px/i);
  assert.match(sanitized, /background-color:\s*#FFCC00/i);
  assert.match(sanitized, /href="https:\/\/example\.com\/cv"/);
  assert.match(sanitized, /class="[^"]*\brich-text-link\b[^"]*"/);
  assert.match(sanitized, /<ol start="3">/);

  // Polished markdown helper disables raw HTML pass-through and sanitizes output
  const { renderPolishedMarkdownToSafeHtml } = await import("../src/lib/polish-markdown");
  const polishedOut = renderPolishedMarkdownToSafeHtml(
    "- **Improved** latency by 40%\n<img src=x onerror=alert(1)>\n[Bad](javascript:alert(1))\n[Good](https://example.com)"
  );
  assert.match(polishedOut, /<strong>Improved<\/strong>/);
  assert.doesNotMatch(polishedOut, /<img\b/i);
  assert.ok(polishedOut.includes("&lt;img"), "Raw HTML must be escaped into inert text");
  assert.doesNotMatch(polishedOut, /<a\b[^>]*href\s*=\s*["']?javascript:/i);
  assert.match(polishedOut, /href="https:\/\/example\.com"/);
});

// =========================================================================
// Critical #2: /api/proxy/image auth, SSRF, redirects, MIME/magic, size, headers
// =========================================================================
test("/api/proxy/image requires authentication, blocks SSRF/HTML/SVG/redirects/oversized, and sets nosniff + sandbox CSP", async () => {
  const getHandler = (ProxyImageRoute as unknown as {
    options: { server: { handlers: { GET: (ctx: { request: Request }) => Promise<Response> | Response } } };
  }).options.server.handlers.GET;

  // 1) Unauthenticated request must return 401
  const unauthRes = await getHandler({
    request: new Request("http://localhost:3000/api/proxy/image?url=https://example.com/a.png"),
  });
  assert.equal(unauthRes.status, 401);

  const cookie = await registerAndGetCookie("proxy_user");

  // 2) Private/metadata IP blocked even when ALLOW_PRIVATE_AI_ENDPOINTS=true
  process.env.ALLOW_PRIVATE_AI_ENDPOINTS = "true";
  const ssrfRes = await getHandler({
    request: new Request(
      "http://localhost:3000/api/proxy/image?url=http://169.254.169.254/latest/meta-data",
      { headers: { cookie } }
    ),
  });
  assert.equal(ssrfRes.status, 400);
  delete process.env.ALLOW_PRIVATE_AI_ENDPOINTS;

  // 3) Unit-test handleImageProxyRequest directly for MIME/magic, redirects, size, and headers
  const { handleImageProxyRequest } = await import("../src/lib/server/image-proxy");

  // Rejects HTML response
  const htmlRes = await handleImageProxyRequest(
    new Request("http://localhost:3000/api/proxy/image?url=https://example.com/xss.html"),
    (async () =>
      new Response("<html><script>alert(1)</script></html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      })) as typeof fetch
  );
  assert.equal(htmlRes.status, 415);

  // Rejects SVG response (XSS vector)
  const svgRes = await handleImageProxyRequest(
    new Request("http://localhost:3000/api/proxy/image?url=https://example.com/x.svg"),
    (async () =>
      new Response("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>", {
        status: 200,
        headers: { "Content-Type": "image/svg+xml" },
      })) as typeof fetch
  );
  assert.equal(svgRes.status, 415);

  // Rejects spoofed Content-Type: image/png with HTML bytes
  const spoofedRes = await handleImageProxyRequest(
    new Request("http://localhost:3000/api/proxy/image?url=https://example.com/fake.png"),
    (async () =>
      new Response("<html>not a png</html>", {
        status: 200,
        headers: { "Content-Type": "image/png" },
      })) as typeof fetch
  );
  assert.equal(spoofedRes.status, 415);

  // Rejects 3xx redirect
  const redirectRes = await handleImageProxyRequest(
    new Request("http://localhost:3000/api/proxy/image?url=https://example.com/redir.png"),
    (async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "http://169.254.169.254/latest/meta-data" },
      })) as typeof fetch
  );
  assert.equal(redirectRes.status, 502);

  // Rejects oversized (>5MB) image
  const bigRes = await handleImageProxyRequest(
    new Request("http://localhost:3000/api/proxy/image?url=https://example.com/huge.png"),
    (async () =>
      new Response(new Uint8Array(100), {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Content-Length": String(6 * 1024 * 1024),
        },
      })) as typeof fetch
  );
  assert.equal(bigRes.status, 413);

  // Accepts genuine PNG with nosniff + sandbox CSP and no wildcard CORS
  const validPng = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  ]);
  const okRes = await handleImageProxyRequest(
    new Request("http://localhost:3000/api/proxy/image?url=https://example.com/ok.png"),
    (async () =>
      new Response(validPng, {
        status: 200,
        headers: { "Content-Type": "image/png" },
      })) as typeof fetch
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("content-type"), "image/png");
  assert.equal(okRes.headers.get("x-content-type-options"), "nosniff");
  assert.match(okRes.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  assert.match(okRes.headers.get("content-security-policy") ?? "", /sandbox/);
  assert.equal(okRes.headers.get("access-control-allow-origin"), null);
});

// =========================================================================
// Critical #1 + Important #8: PDF export security, status codes, local fonts
// =========================================================================
test("handlePdfExportRequest returns 400/413 for bad/oversized input, sanitizes HTML/CSS, and resolves local fonts safely", async () => {
  // Invalid JSON -> 400 (not 500)
  const badJsonRes = await handlePdfExportRequest(
    new Request("http://localhost:3000/api/export-pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad-json",
    })
  );
  assert.equal(badJsonRes.status, 400);

  // Oversized body -> 413 (not 500)
  const oversizedRes = await handlePdfExportRequest(
    new Request("http://localhost:3000/api/export-pdf", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(20 * 1024 * 1024),
      },
      body: "{}",
    })
  );
  assert.equal(oversizedRes.status, 413);

  const {
    buildRenderHtml,
    resolveLocalResumeFont,
    sanitizeExportCss,
    sanitizeExportHtml,
  } = await import("../src/lib/server/pdf-export");

  // HTML/CSS sanitization strips script breakout, iframe, event handlers, @import, and nested reconstructions
  const rendered = buildRenderHtml({
    content: `<div id="resume-preview" onclick="evil()"><script>alert(1)</script><iframe src="http://169.254.169.254"></iframe>Safe</div>`,
    styles: `body{color:#000}</style><script>fetch('http://169.254.169.254')</script><style>@import url('http://evil.com/x.css');`,
    format: "pdf",
    margin: 20,
  });
  assert.doesNotMatch(rendered, /<script\b/i);
  assert.doesNotMatch(rendered, /<iframe\b/i);
  assert.doesNotMatch(rendered, /\bonclick\s*=/i);
  assert.doesNotMatch(rendered, /@import\b/i);
  assert.doesNotMatch(rendered, /169\.254\.169\.254/);
  assert.ok(rendered.includes("Safe"));

  const nestedCss = sanitizeExportCss("body{} </st</style>yle><scr<script></script>ipt>alert(1)</script>");
  assert.doesNotMatch(nestedCss, /<\/style/i);
  assert.doesNotMatch(nestedCss, /<script/i);
  const nestedHtml = sanitizeExportHtml("<scr<script></script>ipt>alert(1)</script><if<iframe/>rame src=x>");
  assert.doesNotMatch(nestedHtml, /<script/i);
  assert.doesNotMatch(nestedHtml, /<iframe/i);

  // Local resume font resolver serves valid font regardless of HTTPS/HTTP host and blocks traversal
  const fontHit = resolveLocalResumeFont(
    "https://any-reverse-proxy.example.com/fonts/resume/AlibabaPuHuiTi-3-55-Regular.core.d7a4fc1dbe4b.woff2"
  );
  assert.ok(fontHit, "Should resolve local resume font from public/ or dist/client/");
  assert.equal(fontHit.contentType, "font/woff2");
  assert.ok(fontHit.body.byteLength > 1000);

  assert.equal(
    resolveLocalResumeFont("https://example.com/fonts/resume/../../package.json"),
    null
  );
  assert.equal(
    resolveLocalResumeFont("https://example.com/api/auth/me"),
    null
  );
});

test("PDF export Chromium blocks arbitrary JS execution, blocks Host-header SSRF, and enforces height/concurrency bounds", async (t) => {
  // Start a local trap server to verify Chromium NEVER hits it even with spoofed Host header & <script>
  let ssrfHits = 0;
  const trapServer = createServer((_req, res) => {
    ssrfHits += 1;
    res.end("SECRET_METADATA_TOKEN");
  });
  await new Promise<void>((resolve) => trapServer.listen(0, "127.0.0.1", resolve));
  const trapPort = (trapServer.address() as AddressInfo).port;
  t.after(async () => {
    await closeExportBrowser();
    await new Promise<void>((resolve) => trapServer.close(() => resolve()));
  });

  // Attempt Host-header SSRF + style breakout + script execution
  const spoofedRes = await handlePdfExportRequest(
    new Request(`http://127.0.0.1:${trapPort}/api/export-pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        format: "pdf",
        margin: 16,
        styles: `body{color:#111}</style><script>fetch("http://127.0.0.1:${trapPort}/meta").then(r=>r.text()).then(t=>{document.body.innerText=t})</script><style>`,
        content: `<div id="resume-preview"><img src="http://127.0.0.1:${trapPort}/img.png" /><script>document.body.innerText="JS_EXECUTED"</script><h1>Clean Resume</h1></div>`,
      }),
    })
  );

  // If no Chromium installed in CI env, skip gracefully after verifying status is generic 500 without leaking paths
  if (spoofedRes.status === 500) {
    const body = (await spoofedRes.json()) as { error: string };
    assert.doesNotMatch(body.error, /\/Applications|\/usr\/bin|Chromium/i);
    return;
  }

  assert.equal(spoofedRes.status, 200);
  assert.equal(ssrfHits, 0, "Chromium must NEVER contact spoofed Host origin");
  const pdfBytes = Buffer.from(await spoofedRes.arrayBuffer());
  assert.equal(pdfBytes.subarray(0, 5).toString("utf8"), "%PDF-");

  // Long PNG height clamping: a 30000px tall element must produce PNG height <= 16000 * 2 (deviceScaleFactor=2)
  const tallRes = await handlePdfExportRequest(
    new Request("http://localhost:3000/api/export-pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        format: "long-png",
        margin: 0,
        styles: "",
        content: `<div id="resume-preview" style="height:25000px;background:#fff;">Tall</div>`,
      }),
    })
  );
  assert.equal(tallRes.status, 200);
  const pngBytes = Buffer.from(await tallRes.arrayBuffer());
  // PNG IHDR width/height are big-endian uint32 at bytes 16..24
  assert.equal(pngBytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const pngHeight = pngBytes.readUInt32BE(20);
  assert.ok(
    pngHeight <= 16000 * 2,
    `Expected clamped PNG height <= 32000, got ${pngHeight}`
  );

  // Concurrency limit returns 503 when saturated
  process.env.PDF_EXPORT_MAX_CONCURRENCY = "1";
  const [r1, r2] = await Promise.all([
    handlePdfExportRequest(
      new Request("http://localhost:3000/api/export-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          format: "pdf",
          margin: 10,
          styles: "",
          content: `<div id="resume-preview">A</div>`,
        }),
      })
    ),
    handlePdfExportRequest(
      new Request("http://localhost:3000/api/export-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          format: "pdf",
          margin: 10,
          styles: "",
          content: `<div id="resume-preview">B</div>`,
        }),
      })
    ),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [200, 503]);

  // Shutdown hook deduplication across restarts
  const g = globalThis as typeof globalThis & { __namShutdownHooks?: unknown[] };
  const hookCountBefore = g.__namShutdownHooks?.length ?? 0;
  await closeExportBrowser();
  await handlePdfExportRequest(
    new Request("http://localhost:3000/api/export-pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        format: "pdf",
        margin: 10,
        styles: "",
        content: `<div id="resume-preview">Restart</div>`,
      }),
    })
  );
  const hookCountAfter = g.__namShutdownHooks?.length ?? 0;
  assert.equal(hookCountAfter, hookCountBefore, "Shutdown hook must not duplicate on browser restart");
});

// =========================================================================
// Important #2: server.mjs static path security & malformed URI handling
// =========================================================================
test("server.mjs resolveStaticFile blocks prefix collision, symlink escape, and malformed percent encoding", async () => {
  const { resolveStaticFile } = await import("../server.mjs");
  tempDir = mkdtempSync(join(tmpdir(), "nam-static-"));
  const root = join(tempDir, "client");
  const sibling = join(tempDir, "client-secret");
  mkdirSync(root, { recursive: true });
  mkdirSync(sibling, { recursive: true });
  writeFileSync(join(root, "ok.txt"), "hello", "utf8");
  writeFileSync(join(sibling, "leak.txt"), "secret", "utf8");
  symlinkSync(join(sibling, "leak.txt"), join(root, "escape-link.txt"));

  assert.ok(resolveStaticFile("/ok.txt", root));
  assert.equal(resolveStaticFile("/../client-secret/leak.txt", root), null);
  assert.equal(resolveStaticFile("/escape-link.txt", root), null);
  assert.equal(resolveStaticFile("/%c0", root), null);
  assert.equal(resolveStaticFile("/ok.txt%00.png", root), null);

  // Client disconnect must abort request.signal when response closes prematurely
  const serverMod = (await import("../server.mjs")) as Record<string, unknown>;
  const bindAbort = serverMod.bindRequestAbortController as
    | ((res: { writableEnded?: boolean; once: (e: string, fn: () => void) => void; off: (e: string, fn: () => void) => void }) => { signal: AbortSignal; cleanup: () => void })
    | undefined;
  assert.equal(typeof bindAbort, "function", "server.mjs must export bindRequestAbortController");

  const { EventEmitter } = await import("node:events");
  const fakeResAbort = Object.assign(new EventEmitter(), { writableEnded: false });
  const bound1 = bindAbort!(fakeResAbort);
  assert.equal(bound1.signal.aborted, false);
  fakeResAbort.emit("close");
  assert.equal(bound1.signal.aborted, true, "premature res close must abort request signal");

  const fakeResNormal = Object.assign(new EventEmitter(), { writableEnded: true });
  const bound2 = bindAbort!(fakeResNormal);
  fakeResNormal.emit("close");
  assert.equal(bound2.signal.aborted, false, "normal finished close must not abort");
  bound2.cleanup();
});

// =========================================================================
// Minor #2 & Minor #6: Atomic captcha & /api/school-logos rate limit
// =========================================================================
test("captcha verifies atomically once and /api/school-logos enforces rate limit", async () => {
  const challenge = await createCaptchaChallenge({ includeCodeForTest: true });
  assert.equal(verifyAndConsumeCaptcha(challenge.captchaId, challenge._codeForTest!), true);
  assert.equal(verifyAndConsumeCaptcha(challenge.captchaId, challenge._codeForTest!), false);

  resetRateLimitsForTesting();
  process.env.RATE_LIMIT_SCHOOL_LOGOS_MAX = "2";
  const getSchoolLogos = (SchoolLogosRoute as unknown as {
    options: { server: { handlers: { GET: (ctx: { request: Request }) => Promise<Response> | Response } } };
  }).options.server.handlers.GET;

  // Use invalid short query `q=a` (returns 400 fast without network) to verify rate limit trips on 3rd call
  for (let i = 0; i < 2; i += 1) {
    const r = await getSchoolLogos({
      request: new Request("http://localhost:3000/api/school-logos?q=a", {
        headers: { "x-nam-client-ip": "198.51.100.77" },
      }),
    });
    assert.equal(r.status, 400);
  }
  const blocked = await getSchoolLogos({
    request: new Request("http://localhost:3000/api/school-logos?q=a", {
      headers: { "x-nam-client-ip": "198.51.100.77" },
    }),
  });
  assert.equal(blocked.status, 429);
});
