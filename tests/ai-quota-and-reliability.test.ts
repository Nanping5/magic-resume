import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import {
  AI_PROVIDERS,
  getModelPdfMode,
  type AIModelProfile,
} from "../src/config/ai-models";
import { MAX_PDF_REQUEST_BYTES } from "../src/config/pdf-import";
import { ResumeImportError } from "../src/lib/resume-import-schema";
import { requestNativePdfImport } from "../src/lib/pdf-import-client";
import {
  assertOfficialAIQuota,
  getOfficialAIQuotaStatus,
  recordOfficialAIUsage,
  releaseOfficialAIQuotaReservation,
} from "../src/lib/server/ai-quota";
import {
  buildAIRequest,
  createTextStream,
  fetchAI,
} from "../src/lib/server/ai-provider";
import { handleTextRequest } from "../src/lib/server/ai-text";
import { handleModelsRequest } from "../src/lib/server/ai-models";
import { closeDb } from "../src/lib/server/db";
import {
  loadOfficialAIConfig,
  OFFICIAL_DEFAULT_MODEL_SLOT,
  resetOfficialAIConfigCache,
} from "../src/lib/server/official-ai";
import {
  extractMarkdownWithMinerU,
  sanitizeExtractedMarkdown,
  sanitizeUrlForLog,
  type MinerUConfig,
} from "../src/lib/server/mineru";
import { handleResumeImport, validateImportInput } from "../src/lib/server/resume-import";
import { extractMarkdownFromZip, ZipExtractError } from "../src/lib/server/zip-extract";
import { resetRateLimitsForTesting } from "../src/lib/server/rate-limit";
import { migrateAISettings } from "../src/store/ai-config-migration";
import { createAIConfigStore } from "../src/store/useAIConfigStore";

let tempDir: string | null = null;

function buildValidZip(
  entries: Array<{
    name: string;
    content: Buffer | string;
    deflate?: boolean;
    generalFlag?: number;
    overrideCrc32?: number;
    overrideUncompressedSize?: number;
  }>
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content, "utf8");
    const method = entry.deflate ? 8 : 0;
    const payload = entry.deflate ? deflateRawSync(rawBuf) : rawBuf;
    const flag = entry.generalFlag ?? 0x0800;
    const checksum = entry.overrideCrc32 ?? crc32(rawBuf);
    const declaredUncompressed = entry.overrideUncompressedSize ?? rawBuf.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flag, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum >>> 0, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(declaredUncompressed, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flag, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(checksum >>> 0, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(declaredUncompressed, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);

    localParts.push(local, nameBuf, payload);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

beforeEach(() => {
  process.env.DATABASE_PATH = ":memory:";
  delete process.env.OFFICIAL_AI_ENABLED;
  delete process.env.OFFICIAL_AI_CONFIG_PATH;
  delete process.env.OFFICIAL_AI_UPSTREAM_PROVIDER;
  delete process.env.OFFICIAL_AI_PROTOCOL;
  delete process.env.OFFICIAL_AI_BASE_URL;
  delete process.env.OFFICIAL_AI_API_KEY;
  delete process.env.OFFICIAL_AI_TEXT_MODEL;
  delete process.env.OFFICIAL_AI_PDF_MODEL;
  delete process.env.OFFICIAL_AI_PDF_MODE;
  delete process.env.OFFICIAL_AI_USER_DAILY_INPUT_TOKENS;
  delete process.env.OFFICIAL_AI_GLOBAL_DAILY_INPUT_TOKENS;
  delete process.env.OFFICIAL_AI_USER_DAILY_OUTPUT_TOKENS;
  delete process.env.OFFICIAL_AI_GLOBAL_DAILY_OUTPUT_TOKENS;
  delete process.env.OFFICIAL_AI_USER_DAILY_REQUESTS;
  delete process.env.OFFICIAL_AI_GLOBAL_DAILY_REQUESTS;
  delete process.env.MINERU_ENABLED;
  delete process.env.MINERU_ALLOW_BYOK;
  delete process.env.MINERU_USER_DAILY_FILES;
  delete process.env.MINERU_GLOBAL_DAILY_FILES;
  delete process.env.RATE_LIMIT_MINERU_MAX;
  delete process.env.RATE_LIMIT_DISABLED;
  resetOfficialAIConfigCache();
  closeDb();
});

afterEach(() => {
  closeDb();
  resetOfficialAIConfigCache();
  delete process.env.DATABASE_PATH;
  delete process.env.OFFICIAL_AI_ENABLED;
  delete process.env.OFFICIAL_AI_CONFIG_PATH;
  delete process.env.OFFICIAL_AI_UPSTREAM_PROVIDER;
  delete process.env.OFFICIAL_AI_PROTOCOL;
  delete process.env.OFFICIAL_AI_BASE_URL;
  delete process.env.OFFICIAL_AI_API_KEY;
  delete process.env.OFFICIAL_AI_TEXT_MODEL;
  delete process.env.OFFICIAL_AI_PDF_MODEL;
  delete process.env.OFFICIAL_AI_PDF_MODE;
  delete process.env.OFFICIAL_AI_USER_DAILY_INPUT_TOKENS;
  delete process.env.OFFICIAL_AI_GLOBAL_DAILY_INPUT_TOKENS;
  delete process.env.OFFICIAL_AI_USER_DAILY_OUTPUT_TOKENS;
  delete process.env.OFFICIAL_AI_GLOBAL_DAILY_OUTPUT_TOKENS;
  delete process.env.OFFICIAL_AI_USER_DAILY_REQUESTS;
  delete process.env.OFFICIAL_AI_GLOBAL_DAILY_REQUESTS;
  delete process.env.MINERU_ENABLED;
  delete process.env.MINERU_ALLOW_BYOK;
  delete process.env.MINERU_USER_DAILY_FILES;
  delete process.env.MINERU_GLOBAL_DAILY_FILES;
  delete process.env.RATE_LIMIT_MINERU_MAX;
  delete process.env.RATE_LIMIT_DISABLED;
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

// =========================================================================
// Critical #7a + Minor #4: Output tokens & daily request count caps + non-negative clamp
// =========================================================================
test("Official AI quota enforces daily request count and output token limits and never goes negative", () => {
  const nowMs = Date.UTC(2026, 11, 10, 10, 0, 0);
  process.env.OFFICIAL_AI_USER_DAILY_INPUT_TOKENS = "1000000";
  process.env.OFFICIAL_AI_USER_DAILY_REQUESTS = "2";
  process.env.OFFICIAL_AI_USER_DAILY_OUTPUT_TOKENS = "1000";

  // 2 requests allowed, 3rd blocked by daily request cap even when input tokens remain plenty
  const r1 = assertOfficialAIQuota("req-limit-user", 100, { nowMs });
  recordOfficialAIUsage(
    "req-limit-user",
    { inputTokens: 100, cachedInputTokens: 0, totalInputTokens: 100, outputTokens: 200 },
    { nowMs, dateUtc: r1.dateUtc, reservedInputTokens: 100 }
  );
  const r2 = assertOfficialAIQuota("req-limit-user", 100, { nowMs });
  recordOfficialAIUsage(
    "req-limit-user",
    { inputTokens: 100, cachedInputTokens: 0, totalInputTokens: 100, outputTokens: 200 },
    { nowMs, dateUtc: r2.dateUtc, reservedInputTokens: 100 }
  );

  assert.throws(
    () => assertOfficialAIQuota("req-limit-user", 100, { nowMs }),
    (err: unknown) => err instanceof ResumeImportError && err.code === "quotaExceeded"
  );

  // Failed request releases request_count reservation too
  process.env.OFFICIAL_AI_USER_DAILY_REQUESTS = "1";
  const rFail = assertOfficialAIQuota("release-req-user", 100, { nowMs });
  releaseOfficialAIQuotaReservation("release-req-user", 100, rFail.dateUtc);
  // Can still make 1 request after release!
  assert.doesNotThrow(() => assertOfficialAIQuota("release-req-user", 100, { nowMs }));

  // Output token limit blocks further calls even with small input
  process.env.OFFICIAL_AI_USER_DAILY_REQUESTS = "100";
  process.env.OFFICIAL_AI_USER_DAILY_OUTPUT_TOKENS = "500";
  const rOut = assertOfficialAIQuota("out-limit-user", 50, { nowMs });
  recordOfficialAIUsage(
    "out-limit-user",
    { inputTokens: 50, cachedInputTokens: 0, totalInputTokens: 50, outputTokens: 600 },
    { nowMs, dateUtc: rOut.dateUtc, reservedInputTokens: 50 }
  );
  assert.throws(
    () => assertOfficialAIQuota("out-limit-user", 50, { nowMs }),
    (err: unknown) => err instanceof ResumeImportError && err.code === "quotaExceeded"
  );

  // Minor #4: recordOfficialAIUsage clamps subtraction to >= 0
  recordOfficialAIUsage(
    "clamp-neg-user",
    { inputTokens: 10, cachedInputTokens: 0, totalInputTokens: 10, outputTokens: 0 },
    { nowMs, reservedInputTokens: 9999 }
  );
  assert.equal(getOfficialAIQuotaStatus("clamp-neg-user", { nowMs }).userUsed, 0);
});

// =========================================================================
// Critical #7b: Anthropic streaming input & output token accounting
// =========================================================================
test("handleTextRequest accurately extracts Anthropic streaming input/cache/output tokens from message_start and message_delta", async () => {
  process.env.OFFICIAL_AI_ENABLED = "true";
  process.env.OFFICIAL_AI_UPSTREAM_PROVIDER = "anthropic";
  process.env.OFFICIAL_AI_PROTOCOL = "anthropic";
  process.env.OFFICIAL_AI_BASE_URL = "https://api.anthropic.com/v1";
  process.env.OFFICIAL_AI_API_KEY = "sk-ant-test";
  process.env.OFFICIAL_AI_TEXT_MODEL = "claude-sonnet-5";
  resetOfficialAIConfigCache();

  const ssePayload = [
    `event: message_start\ndata: ${JSON.stringify({
      type: "message_start",
      message: {
        id: "msg_1",
        usage: {
          input_tokens: 1200,
          cache_read_input_tokens: 800,
          cache_creation_input_tokens: 500,
          output_tokens: 1,
        },
      },
    })}\n\n`,
    `event: content_block_delta\ndata: ${JSON.stringify({
      type: "content_block_delta",
      delta: { type: "text_delta", text: "Polished resume bullet." },
    })}\n\n`,
    `event: message_delta\ndata: ${JSON.stringify({
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: 345 },
    })}\n\n`,
    `event: message_stop\ndata: {"type":"message_stop"}\n\n`,
  ].join("");

  const resp = await handleTextRequest(
    new Request("http://localhost:3000/api/polish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        connection: {
          provider: "official",
          protocol: "anthropic",
          apiKey: "",
          model: OFFICIAL_DEFAULT_MODEL_SLOT,
          baseUrl: "",
        },
        content: "Short bullet",
      }),
    }),
    "polish",
    (async () =>
      new Response(ssePayload, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      })) as typeof fetch,
    { userId: "ant-stream-user" }
  );

  assert.equal(resp.status, 200);
  const text = await resp.text();
  assert.equal(text, "Polished resume bullet.");

  const status = getOfficialAIQuotaStatus("ant-stream-user");
  // Must reflect real 1200 + 800 + 500 = 2500 input tokens, NOT fallbackEstimate!
  assert.equal(status.userUsed, 2500);
  assert.equal(status.userOutputUsed, 345);

  // When an Official AI streaming upstream omits usage chunks entirely, outputTokens must
  // settle to a conservative estimate based on emitted characters rather than 0.
  process.env.OFFICIAL_AI_UPSTREAM_PROVIDER = "openai";
  process.env.OFFICIAL_AI_PROTOCOL = "chat-completions";
  process.env.OFFICIAL_AI_BASE_URL = "https://api.openai.com/v1";
  process.env.OFFICIAL_AI_TEXT_MODEL = "gpt-4o-mini";
  resetOfficialAIConfigCache();

  const emittedText = "Optimized resume bullet with measurable 40% latency reduction across services.";
  const noUsageSse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: emittedText } }] })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");

  const noUsageResp = await handleTextRequest(
    new Request("http://localhost:3000/api/polish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "Built a service",
        connection: { provider: "official", model: "official:text" },
      }),
    }),
    "polish",
    (async () =>
      new Response(noUsageSse, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      })) as typeof fetch,
    { userId: "no-usage-stream-user" }
  );
  assert.equal(noUsageResp.status, 200);
  assert.equal(await noUsageResp.text(), emittedText);

  const noUsageStatus = getOfficialAIQuotaStatus("no-usage-stream-user");
  assert.ok(
    noUsageStatus.userOutputUsed >= Math.ceil(emittedText.length / 2),
    `expected conservative output fallback >= ${Math.ceil(emittedText.length / 2)}, got ${noUsageStatus.userOutputUsed}`
  );
});

// =========================================================================
// Critical #7c: MinerU quota & pre-check against Official quota & fake BYOK
// =========================================================================
test("handleResumeImport blocks MinerU when official quota exhausted, blocks fake BYOK from shared MinerU by default, and enforces MinerU daily file quota", async () => {
  process.env.OFFICIAL_AI_ENABLED = "true";
  process.env.OFFICIAL_AI_UPSTREAM_PROVIDER = "openai";
  process.env.OFFICIAL_AI_PROTOCOL = "chat-completions";
  process.env.OFFICIAL_AI_BASE_URL = "https://api.openai.com/v1";
  process.env.OFFICIAL_AI_API_KEY = "sk-official-test";
  process.env.OFFICIAL_AI_TEXT_MODEL = "gpt-5.6-luna";
  process.env.OFFICIAL_AI_PDF_MODEL = "gpt-5.6-luna";
  process.env.OFFICIAL_AI_PDF_MODE = "image";
  process.env.OFFICIAL_AI_USER_DAILY_INPUT_TOKENS = "100";
  resetOfficialAIConfigCache();

  const pdfData = `data:application/pdf;base64,${Buffer.from("%PDF-1.7\nhello").toString("base64")}`;
  const mineruCfg: MinerUConfig = {
    enabled: true,
    apiKey: "mineru-secret",
    baseUrl: "https://mineru.net",
    modelVersion: "vlm",
    language: "ch",
    timeoutMs: 5000,
    pollIntervalMs: 50,
  };

  // 1) Official user with exhausted quota must NOT invoke MinerU
  recordOfficialAIUsage("exhausted-official", {
    inputTokens: 100,
    cachedInputTokens: 0,
    totalInputTokens: 100,
  });
  let mineruCalled = false;
  const overQuotaRes = await handleResumeImport(
    new Request("http://localhost:3000/api/resume-import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "official",
        protocol: "chat-completions",
        apiKey: "",
        model: OFFICIAL_DEFAULT_MODEL_SLOT,
        baseUrl: "",
        format: "pdf",
        pdfData,
        fileName: "cv.pdf",
        preferMineru: true,
      }),
    }),
    (() => assert.fail("LLM must not be called when quota exceeded")) as typeof fetch,
    {
      userId: "exhausted-official",
      mineruConfig: mineruCfg,
      mineruFetcher: (async () => {
        mineruCalled = true;
        return Response.json({});
      }) as typeof fetch,
    }
  );
  assert.equal(overQuotaRes.status, 429);
  assert.equal(mineruCalled, false, "Exhausted official user must never trigger MinerU");

  // 2) Fake BYOK request must NOT invoke shared server MinerU by default (allowByok defaults to false)
  let byokMineruCalled = false;
  const fakeByokRes = await handleResumeImport(
    new Request("http://localhost:3000/api/resume-import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "deepseek",
        protocol: "chat-completions",
        apiKey: "fake-byok-key",
        model: "deepseek-flash",
        baseUrl: "https://api.deepseek.com/v1",
        format: "pdf",
        pdfData,
        fileName: "cv.pdf",
        preferMineru: true,
      }),
    }),
    (async () => new Response("Unauthorized", { status: 401 })) as typeof fetch,
    {
      userId: "byok-abuser",
      mineruConfig: mineruCfg,
      mineruFetcher: (async () => {
        byokMineruCalled = true;
        return Response.json({});
      }) as typeof fetch,
    }
  );
  assert.equal(byokMineruCalled, false, "Fake BYOK key must not consume shared MinerU quota by default");
  assert.equal(fakeByokRes.status, 422); // mineruFallbackRequired for image-only model

  // 3) Dedicated per-user MinerU daily file quota prevents exhausting site MinerU quota
  process.env.OFFICIAL_AI_USER_DAILY_INPUT_TOKENS = "1000000";
  process.env.MINERU_USER_DAILY_FILES = "1";
  resetRateLimitsForTesting();
  let mineruHits = 0;
  const makeGoodMineruFetcher = () =>
    (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("/file-urls/batch")) {
        mineruHits += 1;
        return Response.json({
          code: 0,
          data: { batch_id: "b1", file_urls: ["https://oss.example.com/u1"] },
        });
      }
      if (u.includes("oss.example.com")) return new Response(null, { status: 200 });
      if (u.includes("/extract-results/batch/")) {
        return Response.json({
          code: 0,
          data: {
            extract_result: [
              { data_id: "r0", state: "done", full_zip_url: "https://cdn.example.com/r.zip" },
            ],
          },
        });
      }
      return new Response(
        buildValidZip([{ name: "full.md", content: "# 张三\n高级前端工程师 13800138000" }]),
        { status: 200 }
      );
    }) as typeof fetch;

  const llmOkFetcher = (async () =>
    Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: { content: JSON.stringify({ basic: { name: "张三" } }) },
        },
      ],
    })) as typeof fetch;

  const firstOk = await handleResumeImport(
    new Request("http://localhost:3000/api/resume-import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "official",
        protocol: "chat-completions",
        apiKey: "",
        model: OFFICIAL_DEFAULT_MODEL_SLOT,
        baseUrl: "",
        format: "pdf",
        pdfData,
        fileName: "cv.pdf",
        preferMineru: true,
      }),
    }),
    llmOkFetcher,
    { userId: "mineru-quota-user", mineruConfig: mineruCfg, mineruFetcher: makeGoodMineruFetcher() }
  );
  assert.equal(firstOk.status, 200);
  assert.equal(mineruHits, 1);

  // 2nd call exceeds MINERU_USER_DAILY_FILES=1, so MinerU is skipped/fallback instead of hitting MinerU again
  const secondRes = await handleResumeImport(
    new Request("http://localhost:3000/api/resume-import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "official",
        protocol: "chat-completions",
        apiKey: "",
        model: OFFICIAL_DEFAULT_MODEL_SLOT,
        baseUrl: "",
        format: "pdf",
        pdfData,
        fileName: "cv.pdf",
        preferMineru: true,
      }),
    }),
    llmOkFetcher,
    { userId: "mineru-quota-user", mineruConfig: mineruCfg, mineruFetcher: makeGoodMineruFetcher() }
  );
  assert.equal(mineruHits, 1, "Second call past daily MinerU quota must not invoke MinerU");
  assert.equal(secondRes.status, 422);
});

// =========================================================================
// Critical #9: AI assistant does NOT log user out on BYOK 401 authenticationFailed
// =========================================================================
test("useAIAssistantStore distinguishes third-party 401 authenticationFailed from app session unauthorized", async () => {
  const { useAuthStore } = await import("../src/store/useAuthStore");
  const { useAIConfigStore } = await import("../src/store/useAIConfigStore");
  const { useAIAssistantStore } = await import("../src/store/useAIAssistantStore");

  useAuthStore.setState({
    user: { id: "u1", username: "alice", createdAt: "2026-01-01T00:00:00Z" },
    status: "authenticated",
    initialized: true,
  });
  useAIConfigStore.setState({
    models: [
      {
        id: "custom:openai:gpt-4o",
        provider: "openai",
        protocol: "chat-completions",
        name: "My OpenAI",
        apiKey: "sk-bad-key",
        model: "gpt-4o",
        baseUrl: "https://api.openai.com/v1",
        supportsPdf: true,
      },
    ],
    textModelId: "custom:openai:gpt-4o",
    pdfModelId: null,
    officialAILoaded: true,
  });

  const sampleResume = {
    id: "r1",
    title: "Test",
    basic: { name: "Alice", title: "Engineer", email: "", phone: "", location: "" },
    experience: [
      { id: "e1", company: "Acme", position: "SWE", date: "2024", details: "Built systems", visible: true },
    ],
    education: [],
    projects: [],
    skillContent: "",
    customData: {},
    menuSections: [{ id: "experience", title: "Experience", enabled: true, order: 0 }],
  } as any;

  const originalFetch = globalThis.fetch;
  try {
    // 1) Third-party provider 401 authenticationFailed MUST keep user authenticated!
    globalThis.fetch = (async () =>
      Response.json(
        { code: "authenticationFailed", error: { code: "authenticationFailed", message: "Invalid API key" } },
        { status: 401 }
      )) as typeof fetch;

    const ok1 = await useAIAssistantStore.getState().runAnalysis(sampleResume, "zh");
    assert.equal(ok1, false);
    assert.equal(useAuthStore.getState().status, "authenticated", "BYOK 401 must NOT log out app session");
    assert.equal(useAIAssistantStore.getState().error?.code, "authenticationFailed");

    // 2) App session 401 unauthorized MUST trigger logout and leave store cleanly reset
    globalThis.fetch = (async () =>
      Response.json(
        { code: "unauthorized", error: { code: "unauthorized", message: "Session expired" } },
        { status: 401 }
      )) as typeof fetch;

    const ok2 = await useAIAssistantStore.getState().runAnalysis(sampleResume, "zh");
    assert.equal(ok2, false);
    assert.equal(useAuthStore.getState().status, "unauthenticated");
    assert.equal(useAIAssistantStore.getState().error, null, "Must not overwrite reset store with error");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// =========================================================================
// Critical #10: Complete OrcaRouter removal & stale config migration
// =========================================================================
test("OrcaRouter is completely removed from routes/providers and migrateAISettings cleans legacy orcarouter configs", () => {
  assert.equal((AI_PROVIDERS as readonly string[]).includes("orcarouter"), false);
  assert.equal(existsSync(resolve(process.cwd(), "src/routes/api/orcarouter/exchange.ts")), false);
  assert.equal(existsSync(resolve(process.cwd(), "src/routes/auth/orcarouter/callback.tsx")), false);
  assert.equal(existsSync(resolve(process.cwd(), "src/config/orcarouter.ts")), false);

  const migrated = migrateAISettings({
    models: [
      {
        id: "orca-1",
        provider: "orcarouter",
        protocol: "chat-completions",
        name: "Orca Old",
        apiKey: "sk-orca-stale",
        model: "openai/gpt-4o",
        baseUrl: "https://api.orcarouter.ai/v1",
        supportsPdf: true,
      },
      {
        id: "builtin:deepseek:deepseek-flash",
        provider: "deepseek",
        protocol: "chat-completions",
        name: "DeepSeek",
        apiKey: "sk-ds",
        model: "deepseek-flash",
        baseUrl: "https://api.deepseek.com/v1",
        supportsPdf: true,
      },
    ],
    textModelId: "orca-1",
    pdfModelId: "orca-1",
  });

  assert.equal(migrated.models.some((m) => (m.provider as string) === "orcarouter"), false);
  assert.equal(migrated.textModelId, null);
  assert.equal(migrated.pdfModelId, null);
  assert.equal(migrated.models.length, 1);
});

// =========================================================================
// Important #5: buildAIRequest reasoning models, stream_options, DeepSeek thinking
// =========================================================================
test("buildAIRequest handles OpenAI reasoning models, conditional stream_options, official-only DeepSeek thinking, and test maxTokens", async () => {
  // OpenAI o3/gpt-5 on chat-completions uses max_completion_tokens instead of max_tokens
  const o3Req = buildAIRequest(
    {
      provider: "openai",
      protocol: "chat-completions",
      apiKey: "sk-test",
      model: "o3-mini",
      baseUrl: "https://api.openai.com/v1",
    },
    { system: "s", text: "t", maxTokens: 1024 }
  );
  assert.equal((o3Req.body as Record<string, unknown>).max_completion_tokens, 1024);
  assert.equal("max_tokens" in o3Req.body, false);

  // Non-official streaming omits stream_options unless includeUsage is true
  const byokStream = buildAIRequest(
    {
      provider: "openai",
      protocol: "chat-completions",
      apiKey: "sk-test",
      model: "gpt-4o",
      baseUrl: "https://custom-relay.example.com/v1",
    },
    { system: "s", text: "t", stream: true }
  );
  assert.equal("stream_options" in byokStream.body, false);

  const officialStream = buildAIRequest(
    {
      provider: "openai",
      protocol: "chat-completions",
      apiKey: "sk-test",
      model: "gpt-4o",
      baseUrl: "https://api.openai.com/v1",
    },
    { system: "s", text: "t", stream: true, includeUsage: true }
  );
  assert.deepEqual((officialStream.body as Record<string, unknown>).stream_options, {
    include_usage: true,
  });

  // DeepSeek thinking disabled ONLY for official api.deepseek.com, not third-party relays
  const relayDs = buildAIRequest(
    {
      provider: "deepseek",
      protocol: "chat-completions",
      apiKey: "sk-relay",
      model: "deepseek-chat",
      baseUrl: "https://openrouter.ai/api/v1",
    },
    { system: "s", text: "t", disableThinking: true }
  );
  assert.equal("thinking" in relayDs.body, false);

  const officialDs = buildAIRequest(
    {
      provider: "deepseek",
      protocol: "chat-completions",
      apiKey: "sk-ds",
      model: "deepseek-flash",
      baseUrl: "https://api.deepseek.com/v1",
    },
    { system: "s", text: "t", disableThinking: true }
  );
  assert.deepEqual((officialDs.body as Record<string, unknown>).thinking, { type: "disabled" });

  // /api/ai-test uses >= 512 maxTokens and disableThinking: true
  let capturedTestBody: Record<string, unknown> = {};
  const testRes = await handleTextRequest(
    new Request("http://localhost:3000/api/ai-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        connection: {
          provider: "deepseek",
          protocol: "chat-completions",
          apiKey: "sk-ds",
          model: "deepseek-v4-pro",
          baseUrl: "https://api.deepseek.com/v1",
        },
      }),
    }),
    "test",
    (async (_url, init) => {
      capturedTestBody = JSON.parse(String(init?.body ?? "{}"));
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: "OK" } }] });
    }) as typeof fetch
  );
  assert.equal(testRes.status, 200);
  assert.ok(Number(capturedTestBody.max_tokens) >= 512);
  assert.deepEqual(capturedTestBody.thinking, { type: "disabled" });
});

// =========================================================================
// Important #6: MinerU poll interval respected & Stage 2 timeout does not double-fallback
// =========================================================================
test("handleResumeImport does not trigger redundant fallback when Stage 2 LLM times out", async () => {
  const pdfData = `data:application/pdf;base64,${Buffer.from("%PDF-1.7\nhello").toString("base64")}`;
  const mineruCfg: MinerUConfig = {
    enabled: true,
    apiKey: "mineru-key",
    baseUrl: "https://mineru.net",
    modelVersion: "vlm",
    language: "ch",
    timeoutMs: 5000,
    pollIntervalMs: 50,
    allowByok: true,
  };

  let llmCalls = 0;
  const res = await handleResumeImport(
    new Request("http://localhost:3000/api/resume-import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "gemini",
        protocol: "gemini",
        apiKey: "gem-key",
        model: "gemini-3.8-flash",
        baseUrl: "https://generativelanguage.googleapis.com",
        format: "pdf",
        pdfData,
        fileName: "cv.pdf",
        preferMineru: true,
      }),
    }),
    (async () => {
      llmCalls += 1;
      throw new DOMException("Timed out", "TimeoutError");
    }) as typeof fetch,
    {
      mineruConfig: mineruCfg,
      mineruFetcher: (async (url) => {
        const u = String(url);
        if (u.includes("/file-urls/batch")) {
          return Response.json({
            code: 0,
            data: { batch_id: "b1", file_urls: ["https://oss.example.com/u1"] },
          });
        }
        if (u.includes("oss.example.com")) return new Response(null, { status: 200 });
        if (u.includes("/extract-results/batch/")) {
          return Response.json({
            code: 0,
            data: {
              extract_result: [
                { data_id: "r0", state: "done", full_zip_url: "https://cdn.example.com/r.zip" },
              ],
            },
          });
        }
        return new Response(
          buildValidZip([{ name: "full.md", content: "# 李四\n后端工程师 13900139000" }]),
          { status: 200 }
        );
      }) as typeof fetch,
    }
  );

  assert.equal(res.status, 504);
  assert.equal(llmCalls, 1, "Stage 2 LLM TimeoutError must NOT trigger a second heavy fallback call");
});

// =========================================================================
// Important #7 + Minor #5: zip-extract bounds, encryption, CRC-32, true inflate bomb, header dedupe
// =========================================================================
test("zip-extract validates CRC-32, rejects encrypted entries, bounds layout.json, catches deceptive deflate bombs, and preserves short header names", () => {
  // 1) Corrupt CRC-32 rejected
  const badCrcZip = buildValidZip([
    { name: "full.md", content: "# Hello World", deflate: true, overrideCrc32: 0xdeadbeef },
  ]);
  assert.throws(
    () => extractMarkdownFromZip(badCrcZip),
    (err: unknown) => err instanceof ZipExtractError && err.reason === "invalid_zip"
  );

  // 2) Encrypted entry (bit 0 set) rejected
  const encryptedZip = buildValidZip([
    { name: "full.md", content: "# Secret", deflate: false, generalFlag: 0x0801 },
  ]);
  assert.throws(
    () => extractMarkdownFromZip(encryptedZip),
    (err: unknown) => err instanceof ZipExtractError && err.reason === "unsupported_compression"
  );

  // 3) True ZIP bomb with forged small uncompressedSize triggers inflateRawSync ERR_BUFFER_TOO_LARGE
  const bombData = Buffer.alloc(64 * 1024, "A");
  const forgedBombZip = buildValidZip([
    { name: "full.md", content: bombData, deflate: true, overrideUncompressedSize: 100 },
  ]);
  assert.throws(
    () => extractMarkdownFromZip(forgedBombZip, { maxOutputBytes: 4096 }),
    (err: unknown) => err instanceof ZipExtractError && err.reason === "entry_too_large"
  );

  // 4) layout.json size strictly bounded by maxOutputBytes (e.g. maxOutputBytes=2048 -> maxLayout=4096, skips 20KB layout)
  const bigLayout = JSON.stringify({
    pdf_info: [
      {
        page_idx: 0,
        discarded_blocks: [
          {
            type: "header",
            lines: [{ spans: [{ content: "SHOULD_BE_SKIPPED_" + "X".repeat(10000) }] }],
          },
        ],
      },
    ],
  });
  const boundedLayoutZip = buildValidZip([
    { name: "full.md", content: "# Body\nResume content here" },
    { name: "layout.json", content: bigLayout, deflate: true },
  ]);
  const boundedOut = extractMarkdownFromZip(boundedLayoutZip, { maxOutputBytes: 2048 });
  assert.equal(boundedOut.markdown.includes("SHOULD_BE_SKIPPED_"), false);

  // 5) Short header name "林敏" is NOT falsely dropped just because body contains "林敏锐"
  const shortNameLayout = JSON.stringify({
    pdf_info: [
      {
        page_idx: 0,
        discarded_blocks: [
          { type: "header", lines: [{ spans: [{ content: "林敏" }] }] },
        ],
      },
    ],
  });
  const shortNameZip = buildValidZip([
    { name: "full.md", content: "# 工作经历\n团队成员林敏锐协作能力强" },
    { name: "layout.json", content: shortNameLayout, deflate: true },
  ]);
  const recovered = extractMarkdownFromZip(shortNameZip);
  assert.ok(recovered.markdown.startsWith("林敏\n"), `Expected header name recovered, got: ${recovered.markdown}`);
});

// =========================================================================
// Important #9: Heuristic PDF capability preserved & BYOK cleared on session reset
// =========================================================================
test("heuristic PDF capability survives save/getModelPdfMode/migrate and session reset clears BYOK keys", async () => {
  const store = createAIConfigStore();
  const profile: AIModelProfile = {
    id: "custom:openai:my-custom-multimodal-x",
    provider: "openai",
    protocol: "chat-completions",
    name: "Custom VL",
    apiKey: "sk-secret-user-a",
    model: "my-custom-x", // doesn't match narrow local regex, relies on server heuristic
    baseUrl: "https://relay.example.com/v1",
    supportsPdf: true,
    pdfMode: "image",
    capabilitySource: "heuristic",
  };
  store.getState().saveModel(profile);
  const saved = store.getState().models.find((m) => m.id === profile.id)!;
  assert.equal(saved.supportsPdf, true);
  assert.equal(saved.pdfMode, "image");
  assert.equal(getModelPdfMode(saved), "image");

  const migrated = migrateAISettings({
    models: [profile],
    textModelId: profile.id,
    pdfModelId: profile.id,
  });
  assert.equal(migrated.models[0].pdfMode, "image");
  assert.equal(migrated.pdfModelId, profile.id);

  // Session reset clears BYOK keys in shared singleton store
  const { useAIConfigStore } = await import("../src/store/useAIConfigStore");
  const { useAuthStore } = await import("../src/store/useAuthStore");
  useAIConfigStore.getState().saveModel(profile);
  assert.equal(useAIConfigStore.getState().models.some((m) => m.apiKey === "sk-secret-user-a"), true);
  useAuthStore.getState().handleUnauthorized();
  assert.equal(
    useAIConfigStore.getState().models.some((m) => m.apiKey === "sk-secret-user-a"),
    false,
    "Logout/session reset must clear user BYOK API keys from store"
  );
});

// =========================================================================
// Minor #3, #4, #5: /api/models 64KB + protocol, 3xx->502, official-ai non-string, prebuiltBody limit, parens markdown, data URL log, pdf image magic bytes
// =========================================================================
test("Minor robustness fixes: /api/models 64KB & protocol, fetchAI 3xx->502, createTextStream onComplete, official-ai types, prebuiltBody, markdown/url/image checks", async () => {
  // Minor #3: handleModelsRequest rejects > 64KB body
  const hugeModelReq = new Request("http://localhost:3000/api/models", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "openai", apiKey: "k", padding: "x".repeat(70 * 1024) }),
  });
  const hugeModelRes = await handleModelsRequest(hugeModelReq, (async () => Response.json({})) as typeof fetch);
  assert.equal(hugeModelRes.status, 413);

  // Minor #3: handleModelsRequest respects body.protocol ("responses" -> native PDF)
  const protoRes = await handleModelsRequest(
    new Request("http://localhost:3000/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        protocol: "responses",
        apiKey: "sk-test",
        includeCapabilities: true,
      }),
    }),
    (async () => Response.json({ data: [{ id: "gpt-4o" }] })) as typeof fetch
  );
  assert.equal(protoRes.status, 200);
  const protoBody = (await protoRes.json()) as { models: Array<{ id: string; pdfMode?: string }> };
  assert.equal(protoBody.models[0].pdfMode, "native");

  // Minor #4: fetchAI maps 3xx redirect to 502 modelOrEndpointError
  await assert.rejects(
    () =>
      fetchAI(
        {
          provider: "openai",
          protocol: "chat-completions",
          apiKey: "sk-test",
          model: "gpt-4o",
          baseUrl: "https://api.openai.com/v1",
        },
        { system: "s", text: "t" },
        AbortSignal.timeout(2000),
        (async () => new Response(null, { status: 302, headers: { Location: "https://evil.com" } })) as typeof fetch
      ),
    (err: unknown) => err instanceof ResumeImportError && err.status === 502 && err.code === "modelOrEndpointError"
  );

  // Minor #4: createTextStream does not crash if onComplete throws
  const sseBody = new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(new TextEncoder().encode(`data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n`));
      ctrl.close();
    },
  });
  const stream = createTextStream(sseBody, "chat-completions", new AbortController(), {
    onComplete: () => {
      throw new Error("quota DB error");
    },
  });
  const streamedText = await new Response(stream).text();
  assert.equal(streamedText, "hi");

  // Minor #4: official-ai handles non-string JSON values without crashing
  tempDir = mkdtempSync(join(tmpdir(), "nam-official-type-"));
  const cfgPath = join(tempDir, "official-ai.json");
  writeFileSync(
    cfgPath,
    JSON.stringify({ enabled: true, apiKey: 12345, textModel: ["bad"], baseUrl: null }),
    "utf8"
  );
  process.env.OFFICIAL_AI_CONFIG_PATH = cfgPath;
  resetOfficialAIConfigCache();
  const safeCfg = loadOfficialAIConfig();
  assert.equal(safeCfg.enabled, false);

  // Minor #5: requestNativePdfImport rejects oversized prebuiltBody
  await assert.rejects(
    () =>
      requestNativePdfImport(
        {
          provider: "gemini",
          protocol: "gemini",
          apiKey: "k",
          model: "gemini-3.8-flash",
          baseUrl: "https://generativelanguage.googleapis.com",
        },
        "",
        "big.pdf",
        undefined,
        { prebuiltBody: "A".repeat(MAX_PDF_REQUEST_BYTES + 10) }
      ),
    (err: unknown) => err instanceof ResumeImportError && err.code === "requestTooLarge"
  );

  // Minor #5: empty-alt image with parentheses stripped cleanly; data: URL redacted in logs
  const stripped = sanitizeExtractedMarkdown("Header\n![](images/fig_(1).png)\nBody");
  assert.equal(stripped.includes("fig_(1).png"), false);
  assert.equal(sanitizeUrlForLog("data:application/pdf;base64,JVBERi0secret"), "<redacted-url>");

  // Minor #5: format:"pdf" image mode validates real image magic bytes
  assert.throws(
    () =>
      validateImportInput({
        provider: "openai",
        protocol: "chat-completions",
        apiKey: "sk-test",
        model: "gpt-4o",
        baseUrl: "https://api.openai.com/v1",
        format: "pdf",
        images: [`data:image/png;base64,${Buffer.from("NOT_A_PNG").toString("base64")}`],
      }),
    (err: unknown) => err instanceof ResumeImportError && err.code === "invalidImages"
  );
});
