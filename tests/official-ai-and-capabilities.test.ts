import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import {
  canModelParsePdf,
  getModelPdfMode,
  getTaskModel,
  isModelConfigured,
} from "../src/config/ai-models";
import { createAIConfigStore } from "../src/store/useAIConfigStore";
import {
  getPublicOfficialAIStatus,
  OFFICIAL_DEFAULT_MODEL_SLOT,
  resetOfficialAIConfigCache,
  resolveOfficialAIConnection,
} from "../src/lib/server/official-ai";
import {
  handleModelCapabilitiesRequest,
  resetPublicCatalogCacheForTesting,
  resolveModelCapability,
} from "../src/lib/server/model-capabilities";
import { handleTextRequest } from "../src/lib/server/ai-text";
import {
  buildVisionRequest,
  validateImportInput,
} from "../src/lib/server/resume-import";
import { handleModelsRequest } from "../src/lib/server/ai-models";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getItem: (name: string) => {
        const raw = map.get(name);
        return raw ? JSON.parse(raw) : null;
      },
      setItem: (name: string, value: unknown) => {
        map.set(name, JSON.stringify(value));
      },
      removeItem: (name: string) => {
        map.delete(name);
      },
    },
  };
}

const OFFICIAL_ENV_KEYS = [
  "OFFICIAL_AI_CONFIG_PATH",
  "OFFICIAL_AI_ENABLED",
  "OFFICIAL_AI_UPSTREAM_PROVIDER",
  "OFFICIAL_AI_PROTOCOL",
  "OFFICIAL_AI_BASE_URL",
  "OFFICIAL_AI_API_KEY",
  "OFFICIAL_AI_TEXT_MODEL",
  "OFFICIAL_AI_PDF_MODEL",
  "OFFICIAL_AI_PDF_MODE",
  "MODEL_CAPABILITY_CATALOG_DISABLED",
];

let tempDir: string | null = null;

beforeEach(() => {
  for (const key of OFFICIAL_ENV_KEYS) {
    delete process.env[key];
  }
  process.env.DATABASE_PATH = ":memory:";
  resetOfficialAIConfigCache();
  resetPublicCatalogCacheForTesting();
});

afterEach(() => {
  for (const key of OFFICIAL_ENV_KEYS) {
    delete process.env[key];
  }
  delete process.env.DATABASE_PATH;
  resetOfficialAIConfigCache();
  resetPublicCatalogCacheForTesting();
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

test("official free AI is hidden when disabled and exposes zero secrets when enabled via backend config file", async () => {
  // Missing config file => disabled
  tempDir = mkdtempSync(join(tmpdir(), "nam-official-ai-"));
  process.env.OFFICIAL_AI_CONFIG_PATH = join(tempDir, "non-existent.json");
  const disabledStatus = getPublicOfficialAIStatus();
  assert.equal(disabledStatus.enabled, false);
  assert.deepEqual(disabledStatus.models, []);
  assert.equal(disabledStatus.defaultTextModelId, null);
  assert.equal(disabledStatus.defaultPdfModelId, null);

  // Enable via backend JSON config file, even if compose-style empty env vars are present
  const configFile = join(tempDir, "official-ai.json");
  writeFileSync(
    configFile,
    JSON.stringify({
      enabled: true,
      displayName: "Nam简历 官方免费 AI",
      description: "服务端免费托管",
      upstreamProvider: "openai",
      protocol: "chat-completions",
      baseUrl: "https://internal-gateway.example/v1",
      apiKey: "sk-super-secret-official-key",
      textModel: "gpt-4o-mini",
      textModelName: "官方免费模型",
      pdfModel: "gpt-4o-mini",
      pdfMode: "image",
    }),
    "utf8",
  );
  process.env.OFFICIAL_AI_CONFIG_PATH = configFile;
  process.env.OFFICIAL_AI_ENABLED = " ";
  process.env.OFFICIAL_AI_API_KEY = "";
  resetOfficialAIConfigCache();

  const status = getPublicOfficialAIStatus();
  assert.equal(status.enabled, true);
  assert.equal(status.defaultTextModelId, OFFICIAL_DEFAULT_MODEL_SLOT);
  assert.equal(status.defaultPdfModelId, OFFICIAL_DEFAULT_MODEL_SLOT);
  assert.equal(status.models.length, 1);
  assert.equal(status.models[0].pdfMode, "image");

  // Public payload must NEVER expose secrets or internal endpoint
  const serialized = JSON.stringify(status);
  assert.ok(!serialized.includes("sk-super-secret-official-key"));
  assert.ok(!serialized.includes("internal-gateway.example"));

  // Server resolves official slot into real upstream credentials
  const resolved = resolveOfficialAIConnection(OFFICIAL_DEFAULT_MODEL_SLOT);
  assert.equal(resolved.provider, "openai");
  assert.equal(resolved.apiKey, "sk-super-secret-official-key");
  assert.equal(resolved.baseUrl, "https://internal-gateway.example/v1");
  assert.equal(resolved.model, "gpt-4o-mini");

  // Unauthenticated request to Official Free AI MUST be rejected with 401
  const anonResp = await handleTextRequest(
    new Request("http://localhost/api/ai-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        connection: {
          provider: "official",
          protocol: "chat-completions",
          apiKey: "",
          model: OFFICIAL_DEFAULT_MODEL_SLOT,
          baseUrl: "",
        },
      }),
    }),
    "test",
    (() => assert.fail("unauthenticated request must never call upstream")) as typeof fetch,
  );
  assert.equal(anonResp.status, 401);

  // Authenticated handleTextRequest works with provider: "official" and empty frontend apiKey
  let capturedAuthHeader = "";
  let capturedUrl = "";
  const resp = await handleTextRequest(
    new Request("http://localhost/api/ai-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        connection: {
          provider: "official",
          protocol: "chat-completions",
          apiKey: "",
          model: OFFICIAL_DEFAULT_MODEL_SLOT,
          baseUrl: "",
        },
      }),
    }),
    "test",
    (async (url, options) => {
      capturedUrl = String(url);
      capturedAuthHeader = String((options?.headers as Record<string, string>)?.Authorization ?? "");
      return Response.json({
        choices: [{ message: { content: "OK" } }],
      });
    }) as typeof fetch,
    { userId: "user-official-1" },
  );

  assert.equal(resp.status, 200);
  assert.equal(capturedUrl, "https://internal-gateway.example/v1/chat/completions");
  assert.equal(capturedAuthHeader, "Bearer sk-super-secret-official-key");
});

test("AI store defaults to official service when enabled, allows switching to user API, and hides it when disabled", () => {
  const mem = memoryStorage();
  const store = createAIConfigStore(mem.storage);

  // Enable official AI -> automatically becomes default for text & pdf
  store.getState().applyOfficialAIStatus({
    enabled: true,
    displayName: "Nam简历 官方免费 AI",
    description: "免费使用",
    models: [
      {
        id: OFFICIAL_DEFAULT_MODEL_SLOT,
        slot: OFFICIAL_DEFAULT_MODEL_SLOT,
        name: "官方免费模型",
        protocol: "chat-completions",
        supportsPdf: true,
        pdfMode: "image",
        recommended: true,
      },
    ],
    defaultTextModelId: OFFICIAL_DEFAULT_MODEL_SLOT,
    defaultPdfModelId: OFFICIAL_DEFAULT_MODEL_SLOT,
  });

  assert.equal(store.getState().textModelId, OFFICIAL_DEFAULT_MODEL_SLOT);
  assert.equal(store.getState().pdfModelId, OFFICIAL_DEFAULT_MODEL_SLOT);
  assert.equal(store.getState().isConfigured(), true);
  assert.equal(
    isModelConfigured(getTaskModel(store.getState(), "text")),
    true,
  );

  // Official profiles must NOT be persisted into localStorage
  const persistedRaw = mem.map.get("ai-config-storage") ?? "";
  assert.ok(!persistedRaw.includes(`"provider":"official"`));

  // User adds their own API model and switches text task to it
  store.getState().saveModel({
    id: "custom:openai:gpt-4o",
    provider: "openai",
    protocol: "chat-completions",
    name: "My GPT-4o",
    apiKey: "sk-user-key",
    model: "gpt-4o",
    baseUrl: "https://api.openai.com/v1",
    supportsPdf: true,
    pdfMode: "image",
    capabilitySource: "public-catalog",
  });
  store.getState().assignModel("text", "custom:openai:gpt-4o");
  assert.equal(store.getState().textModelId, "custom:openai:gpt-4o");
  assert.equal(store.getState().pdfModelId, OFFICIAL_DEFAULT_MODEL_SLOT);

  // Disable official AI -> official model removed and pdf assignment cleared, user model kept
  store.getState().applyOfficialAIStatus({
    enabled: false,
    displayName: "",
    description: "",
    models: [],
    defaultTextModelId: null,
    defaultPdfModelId: null,
  });
  assert.equal(store.getState().textModelId, "custom:openai:gpt-4o");
  assert.equal(store.getState().pdfModelId, null);
  assert.equal(
    store.getState().models.some((m) => m.provider === "official"),
    false,
  );
});

test("custom model PDF capability detection uses public catalog, provider hints, and safe defaults", async () => {
  // 1. Live public catalog lookup with mocked OpenRouter catalog
  const mockCatalogFetch = (async () =>
    Response.json({
      data: [
        {
          id: "vendor/super-doc-pro",
          architecture: { input_modalities: ["text", "image", "file"] },
        },
        {
          id: "vendor/super-vision-mini",
          architecture: { input_modalities: ["text", "image"] },
        },
        {
          id: "vendor/text-reasoner-v2",
          architecture: { input_modalities: ["text"] },
        },
      ],
    })) as unknown as typeof fetch;

  // Native PDF protocol + file-capable model => native PDF
  const nativeCap = await resolveModelCapability({
    provider: "gemini",
    protocol: "gemini",
    model: "vendor/super-doc-pro",
    fetcher: mockCatalogFetch,
  });
  assert.equal(nativeCap.supportsPdf, true);
  assert.equal(nativeCap.pdfMode, "native");
  assert.equal(nativeCap.source, "public-catalog");

  // Same file+image model on chat-completions => safe image-based PDF mode
  const chatCap = await resolveModelCapability({
    provider: "openai",
    protocol: "chat-completions",
    model: "super-doc-pro",
    fetcher: mockCatalogFetch,
  });
  assert.equal(chatCap.supportsPdf, true);
  assert.equal(chatCap.pdfMode, "image");
  assert.equal(chatCap.source, "public-catalog");

  // Text-only model in catalog => none
  const textCap = await resolveModelCapability({
    provider: "openai",
    protocol: "chat-completions",
    model: "vendor/text-reasoner-v2",
    fetcher: mockCatalogFetch,
  });
  assert.equal(textCap.supportsPdf, false);
  assert.equal(textCap.pdfMode, "none");
  assert.equal(textCap.source, "public-catalog");

  // Unknown custom model not in any catalog or heuristic => safe default "none"
  const unknownCap = await resolveModelCapability({
    provider: "openai",
    protocol: "chat-completions",
    model: "acme-internal-llm-9b",
    fetcher: mockCatalogFetch,
  });
  assert.equal(unknownCap.supportsPdf, false);
  assert.equal(unknownCap.pdfMode, "none");
  assert.equal(unknownCap.source, "unknown");

  // Provider-declared metadata hint from /models response works with includeCapabilities
  const modelsResp = await handleModelsRequest(
    new Request("http://localhost/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "openai",
        apiKey: "sk-test",
        baseUrl: "https://gateway.example/v1",
        includeCapabilities: true,
      }),
    }),
    (async () =>
      Response.json({
        data: [
          {
            id: "Pro/Qwen/Qwen2.5-VL-72B-Instruct",
            architecture: { input_modalities: ["text", "image"] },
          },
          {
            id: "mystery-model-x",
          },
        ],
      })) as typeof fetch,
  );
  assert.equal(modelsResp.status, 200);
  const modelsData = (await modelsResp.json()) as {
    models: Array<{ id: string; supportsPdf?: boolean; pdfMode?: string; capabilitySource?: string }>;
  };
  const qwenVl = modelsData.models.find((m) => m.id === "Pro/Qwen/Qwen2.5-VL-72B-Instruct");
  const mystery = modelsData.models.find((m) => m.id === "mystery-model-x");
  assert.equal(qwenVl?.supportsPdf, true);
  assert.equal(qwenVl?.pdfMode, "image");
  assert.equal(qwenVl?.capabilitySource, "provider-catalog");
  assert.equal(mystery?.supportsPdf, false);
  assert.equal(mystery?.pdfMode, "none");
  assert.equal(mystery?.capabilitySource, "unknown");

  // HTTP /api/model-capabilities endpoint works cleanly
  const capResp = await handleModelCapabilitiesRequest(
    new Request("http://localhost/api/model-capabilities", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "anthropic",
        protocol: "anthropic",
        model: "claude-3-7-sonnet-20250219",
      }),
    }),
    mockCatalogFetch,
  );
  assert.equal(capResp.status, 200);
  const capJson = (await capResp.json()) as { supportsPdf: boolean; pdfMode: string };
  assert.equal(capJson.supportsPdf, true);
  assert.equal(capJson.pdfMode, "native");
});

test("native PDF import protocol payloads match Gemini, Anthropic, and OpenAI Responses, and reject chat-completions", () => {
  const samplePdfData = "data:application/pdf;base64,JVBERi0xLjQ=";

  // Gemini native PDF
  const geminiInput = validateImportInput({
    provider: "gemini",
    protocol: "gemini",
    apiKey: "test-key",
    model: "gemini-2.5-flash",
    baseUrl: "https://generativelanguage.googleapis.com",
    format: "pdf",
    pdfData: samplePdfData,
    fileName: "cv.pdf",
  });
  const geminiReq = buildVisionRequest(geminiInput);
  assert.ok(JSON.stringify(geminiReq.body).includes(`"mimeType":"application/pdf"`));

  // Anthropic native PDF
  const anthropicInput = validateImportInput({
    provider: "anthropic",
    protocol: "anthropic",
    apiKey: "test-key",
    model: "claude-sonnet-5",
    baseUrl: "https://api.anthropic.com/v1",
    format: "pdf",
    pdfData: samplePdfData,
    fileName: "cv.pdf",
  });
  const anthropicReq = buildVisionRequest(anthropicInput);
  assert.ok(JSON.stringify(anthropicReq.body).includes(`"type":"document"`));

  // OpenAI Responses native PDF
  const responsesInput = validateImportInput({
    provider: "openai",
    protocol: "responses",
    apiKey: "test-key",
    model: "gpt-5.6-sol",
    baseUrl: "https://api.openai.com/v1",
    format: "pdf",
    pdfData: samplePdfData,
    fileName: "cv.pdf",
  });
  const responsesReq = buildVisionRequest(responsesInput);
  assert.ok(JSON.stringify(responsesReq.body).includes(`"type":"input_file"`));

  // chat-completions rejects raw pdfData (must use image pipeline)
  assert.throws(() =>
    validateImportInput({
      provider: "openai",
      protocol: "chat-completions",
      apiKey: "test-key",
      model: "gpt-4o",
      baseUrl: "https://api.openai.com/v1",
      format: "pdf",
      pdfData: samplePdfData,
    }),
  );

  // Store preserves catalog-detected custom model PDF capability
  const store = createAIConfigStore(memoryStorage().storage);
  store.getState().saveModel({
    id: "custom:openai:vendor/super-vision",
    provider: "openai",
    protocol: "chat-completions",
    name: "",
    apiKey: "sk-key",
    model: "vendor/super-vision",
    baseUrl: "https://api.openai.com/v1",
    supportsPdf: true,
    pdfMode: "image",
    capabilitySource: "public-catalog",
  });
  const saved = store.getState().models[0];
  assert.equal(canModelParsePdf(saved), true);
  assert.equal(getModelPdfMode(saved), "image");
  store.getState().assignModel("pdf", saved.id);
  assert.equal(store.getState().pdfModelId, saved.id);
});
