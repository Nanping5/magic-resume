import test from "node:test";
import assert from "node:assert/strict";
import type { StateStorage, StorageValue } from "zustand/middleware";
import type { AISettingsData, AIModelProfile } from "@/config/ai-models";
import { migrateAISettings } from "@/store/ai-config-migration";
import { createAIConfigStore } from "@/store/useAIConfigStore";
import { useAuthStore } from "@/store/useAuthStore";
import { useAIAssistantStore } from "@/store/useAIAssistantStore";
import {
  useResumeStore,
  flushResumeCloudSave,
  flushResumePersistence,
} from "@/store/useResumeStore";
import { initialResumeState } from "@/config/initialResumeData";
import { closeDb } from "@/lib/server/db";
import { resetJwtSecretCache } from "@/lib/server/jwt";
import { createCaptchaChallenge } from "@/lib/server/captcha";
import { handleRegisterRequest } from "@/lib/server/auth";
import {
  handleCreateResume,
  handleUpdateResume,
} from "@/lib/server/resumes";

function createMemoryStorage(initial?: StorageValue<AISettingsData>) {
  let raw = initial ? JSON.stringify(initial) : null;
  const backing: StateStorage = {
    getItem: () => raw,
    setItem: (_name, value) => {
      raw = value;
    },
    removeItem: () => {
      raw = null;
    },
  };
  return {
    storage: {
      getItem: (name: string) => {
        const value = backing.getItem(name);
        return typeof value === "string"
          ? (JSON.parse(value) as StorageValue<AISettingsData>)
          : null;
      },
      setItem: (name: string, value: StorageValue<AISettingsData>) =>
        backing.setItem(name, JSON.stringify(value)),
      removeItem: (name: string) => backing.removeItem(name),
    },
    readRaw: () => (raw ? JSON.parse(raw) : null),
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("AI config preserves catalog-detected PDF capabilities, official selections, and explicit unbind across reload", async (t) => {
  const mem = createMemoryStorage();
  const customCatalogModel: AIModelProfile = {
    id: "custom-vision-1",
    provider: "openai",
    protocol: "chat-completions",
    name: "Acme Vision Custom",
    apiKey: "sk-custom-key",
    model: "acme-proprietary-v1",
    baseUrl: "https://api.example.com/v1",
    supportsPdf: true,
    pdfMode: "image",
    capabilitySource: "public-catalog",
  };

  // 1. Save catalog-detected custom model and verify reload preserves pdfMode & pdfModelId
  const store1 = createAIConfigStore(mem.storage);
  store1.getState().saveModel(customCatalogModel);
  store1.getState().assignModel("text", customCatalogModel.id);
  store1.getState().assignModel("pdf", customCatalogModel.id);

  const reloaded1 = createAIConfigStore(mem.storage).getState();
  const reloadedCustom = reloaded1.models.find((m) => m.id === customCatalogModel.id);
  assert.ok(reloadedCustom, "custom model must survive reload");
  assert.equal(reloadedCustom.supportsPdf, true);
  assert.equal(reloadedCustom.pdfMode, "image");
  assert.equal(reloadedCustom.capabilitySource, "public-catalog");
  assert.equal(reloaded1.pdfModelId, customCatalogModel.id);

  // 2. Official AI selection persists across reload once server status loads
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  globalThis.window = globalThis as unknown as Window & typeof globalThis;
  t.after(() => {
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
  });

  const officialPayload = {
    enabled: true,
    displayName: "Official AI",
    description: "Free service",
    models: [
      {
        id: "official:text",
        slot: "text",
        name: "Official Text",
        protocol: "chat-completions",
        supportsPdf: false,
        pdfMode: "none",
        recommended: true,
      },
      {
        id: "official:pdf",
        slot: "pdf",
        name: "Official PDF",
        protocol: "gemini",
        supportsPdf: true,
        pdfMode: "native",
      },
    ],
    defaultTextModelId: "official:text",
    defaultPdfModelId: "official:pdf",
  };

  let failNextOfficialFetch = false;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/ai-official/status")) {
      if (failNextOfficialFetch) {
        return Response.json({ error: "upstreamError" }, { status: 503 });
      }
      return Response.json(officialPayload, { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  const store2 = createAIConfigStore(mem.storage);
  await store2.getState().loadOfficialAI();
  store2.getState().assignModel("text", "official:text");
  store2.getState().assignModel("pdf", "official:pdf");

  // Reload with transient 503 first: must NOT wipe official selection or mark officialAILoaded = true
  failNextOfficialFetch = true;
  const store3 = createAIConfigStore(mem.storage);
  assert.equal(store3.getState().textModelId, "official:text");
  assert.equal(store3.getState().pdfModelId, "official:pdf");
  await store3.getState().loadOfficialAI();
  assert.equal(store3.getState().officialAILoaded, false);
  assert.equal(store3.getState().textModelId, "official:text");

  // Retry succeeds: official profiles populate and official:text / official:pdf remain active
  failNextOfficialFetch = false;
  await store3.getState().loadOfficialAI();
  assert.equal(store3.getState().officialAILoaded, true);
  assert.equal(store3.getState().textModelId, "official:text");
  assert.equal(store3.getState().pdfModelId, "official:pdf");

  // 3. Explicit unbind stays null across reload even when Official AI has defaults
  store3.getState().assignModel("text", null);
  store3.getState().assignModel("pdf", null);

  const migratedRaw = migrateAISettings(mem.readRaw()?.state);
  assert.equal(migratedRaw.userExplicitTextUnassigned, true);
  assert.equal(migratedRaw.userExplicitPdfUnassigned, true);

  const store4 = createAIConfigStore(mem.storage);
  await store4.getState().loadOfficialAI();
  assert.equal(store4.getState().textModelId, null);
  assert.equal(store4.getState().pdfModelId, null);
});

test("useAIAssistantStore prevents cross-resume stale writes, resets on session reset, and preserves quotaExceeded", async (t) => {
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  globalThis.window = globalThis as unknown as Window & typeof globalThis;
  t.after(() => {
    useAIAssistantStore.getState().cancelAnalysis();
    useAuthStore.setState({ user: null, status: "unauthenticated", sessionExpired: false });
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
  });

  // Preload Official AI so getTaskModel(freshConfig, "text") returns official:text
  const { useAIConfigStore } = await import("@/store/useAIConfigStore");
  useAIConfigStore.getState().applyOfficialAIStatus({
    enabled: true,
    displayName: "Official",
    description: "",
    models: [
      {
        id: "official:text",
        slot: "text",
        name: "Official Text",
        protocol: "chat-completions",
        supportsPdf: false,
        pdfMode: "none",
      },
    ],
    defaultTextModelId: "official:text",
    defaultPdfModelId: null,
  });

  const resumeA = { ...structuredClone(initialResumeState), id: "resume-a" };
  const resumeB = { ...structuredClone(initialResumeState), id: "resume-b" };

  // 1. In-flight analysis for A aborted by syncResumeContext(B) cannot overwrite B
  const gate = deferred<Response>();
  globalThis.fetch = (async () => gate.promise) as typeof fetch;

  useAIAssistantStore.setState({
    isOpen: true,
    resumeId: "resume-a",
    mode: "quick-optimize",
    isAnalyzing: false,
    error: null,
    result: null,
  });

  const runPromiseA = useAIAssistantStore.getState().runAnalysis(resumeA, "zh");
  useAIAssistantStore.getState().syncResumeContext(resumeB.id);
  gate.resolve(
    Response.json(
      {
        mode: "quick-optimize",
        summary: "Stale summary from A",
        appliedSkills: [],
        suggestions: [],
        analyzedAt: "2026-12-07T00:00:00Z",
      },
      { status: 200 }
    )
  );
  const okA = await runPromiseA;
  assert.equal(okA, false);
  assert.equal(useAIAssistantStore.getState().resumeId, "resume-b");
  assert.equal(useAIAssistantStore.getState().result, null);
  assert.equal(useAIAssistantStore.getState().isAnalyzing, false);

  // 2. Server 429 quotaExceeded preserves explicit error code instead of generic rateLimited
  globalThis.fetch = (async () =>
    Response.json(
      { code: "quotaExceeded", error: { code: "quotaExceeded", message: "Daily cap hit" } },
      { status: 429 }
    )) as typeof fetch;

  const okB = await useAIAssistantStore.getState().runAnalysis(resumeB, "zh");
  assert.equal(okB, false);
  assert.equal(useAIAssistantStore.getState().error?.code, "quotaExceeded");

  // 3. Logout / session reset clears assistant state and closes drawer
  useAIAssistantStore.setState({
    isOpen: true,
    jobDescription: "Sensitive JD",
    customInstruction: "Secret prompt",
  });
  useAuthStore.getState().handleUnauthorized();
  const afterReset = useAIAssistantStore.getState();
  assert.equal(afterReset.isOpen, false);
  assert.equal(afterReset.resumeId, null);
  assert.equal(afterReset.jobDescription, "");
  assert.equal(afterReset.customInstruction, "");
  assert.equal(afterReset.error, null);
});

test("useResumeStore serializes FIFO per-resume writes, preserves newer edits on failure, skips UI-only saves, and resets isLoaded on error", async (t) => {
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  globalThis.window = globalThis as unknown as Window & typeof globalThis;
  t.after(() => {
    useResumeStore.getState().resetStore();
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
  });

  useResumeStore.getState().resetStore();

  // 1. Failed loadResumes leaves isLoaded = false so retry can run
  let failLoad = true;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/resumes") {
      if (failLoad) return Response.json({ error: "boom" }, { status: 500 });
      return Response.json({ resumes: [] }, { status: 200 });
    }
    throw new Error(`Unexpected: ${url}`);
  }) as typeof fetch;

  await useResumeStore.getState().loadResumes("user-1");
  assert.equal(useResumeStore.getState().isLoaded, false);
  assert.equal(useResumeStore.getState().syncStatus, "error");

  failLoad = false;
  await useResumeStore.getState().loadResumes("user-1");
  assert.equal(useResumeStore.getState().isLoaded, true);
  assert.equal(useResumeStore.getState().syncStatus, "saved");

  // 2. createResume -> updateResume -> flushResumeCloudSave serializes POST before PUT
  const postGate = deferred<Response>();
  const callOrder: Array<{ method: string; url: string; keepalive?: boolean; title?: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const parsedBody =
      typeof init?.body === "string" ? (JSON.parse(init.body) as { title?: string }) : {};
    callOrder.push({
      method,
      url,
      keepalive: init?.keepalive,
      title: parsedBody.title,
    });
    if (method === "POST" && url === "/api/resumes") {
      return postGate.promise;
    }
    return Response.json({ ok: true }, { status: 200 });
  }) as typeof fetch;

  const newId = useResumeStore.getState().createResume(null, true);
  useResumeStore.getState().updateResumeTitle("Edited Before POST Settled");
  const flushPromise = flushResumeCloudSave(newId);

  // Give event loop a tick: PUT must NOT have fired while POST is pending!
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(callOrder.length, 1);
  assert.equal(callOrder[0].method, "POST");

  postGate.resolve(Response.json({ resume: { id: newId } }, { status: 201 }));
  const flushOk = await flushPromise;
  assert.equal(flushOk, true);
  assert.equal(callOrder.length, 2);
  assert.equal(callOrder[1].method, "PUT");
  assert.equal(callOrder[1].title, "Edited Before POST Settled");

  // 3. UI-only updates (setActiveSection / setDraggingProjectId) must NOT enqueue cloud writes
  const callsBeforeUiOnly = callOrder.length;
  useResumeStore.getState().setActiveSection("skills");
  useResumeStore.getState().setDraggingProjectId("proj-1");
  flushResumePersistence();
  await Promise.resolve();
  assert.equal(callOrder.length, callsBeforeUiOnly);

  // 4. Failed in-flight write must NOT overwrite a newer queued edit in dirtyCloudResumes
  const failGate = deferred<Response>();
  let failPut = true;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const parsedBody =
      typeof init?.body === "string" ? (JSON.parse(init.body) as { title?: string }) : {};
    callOrder.push({
      method,
      url: String(input),
      keepalive: init?.keepalive,
      title: parsedBody.title,
    });
    if (failPut) return failGate.promise;
    return Response.json({ ok: true }, { status: 200 });
  }) as typeof fetch;

  useResumeStore.getState().updateResumeTitle("Title V1 Fails");
  const saveV1 = flushResumeCloudSave(newId);
  await new Promise((resolve) => setTimeout(resolve, 0));

  // While V1 is still in flight, V2 edit arrives
  useResumeStore.getState().updateResumeTitle("Title V2 Newer");
  failGate.resolve(Response.json({ error: "serverError" }, { status: 500 }));
  await saveV1;

  // Now retry/flush: V2 must win, NOT stale V1!
  failPut = false;
  await flushResumeCloudSave(newId);
  assert.equal(callOrder[callOrder.length - 1].title, "Title V2 Newer");

  // 5. Large payload (> 60KB) must NOT use keepalive: true
  useResumeStore.getState().updateSkillContent("x".repeat(70 * 1024));
  flushResumePersistence({ keepalive: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const largeWrite = callOrder[callOrder.length - 1];
  assert.equal(largeWrite.keepalive, false);
});

test("useAuthStore preserves authenticated session on transient 429/5xx and flushes resume before logout", async (t) => {
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  globalThis.window = globalThis as unknown as Window & typeof globalThis;
  t.after(() => {
    useResumeStore.getState().resetStore();
    useAuthStore.setState({ user: null, status: "unauthenticated", sessionExpired: false });
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
  });

  const sequence: string[] = [];
  let meStatus = 503;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    sequence.push(`${method} ${url}`);
    if (url === "/api/auth/me") {
      if (meStatus === 401) {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
      return Response.json({ error: "busy" }, { status: meStatus });
    }
    return Response.json({ ok: true }, { status: 200 });
  }) as typeof fetch;

  useAuthStore.setState({
    user: { id: "u1", username: "alice", createdAt: "2026-01-01T00:00:00Z" },
    status: "authenticated",
    sessionExpired: false,
  });

  // 1. 503 does not kick user out
  await useAuthStore.getState().checkAuth({ force: true });
  assert.equal(useAuthStore.getState().status, "authenticated");
  assert.equal(useAuthStore.getState().user?.username, "alice");

  // 2. Dirty resume edit is flushed BEFORE /api/auth/logout
  useResumeStore.setState({
    resumes: {
      r1: { ...structuredClone(initialResumeState), id: "r1" },
    },
    activeResumeId: "r1",
    activeResume: { ...structuredClone(initialResumeState), id: "r1" },
    isLoaded: true,
    loadedUserId: "u1",
  });
  useResumeStore.getState().updateResumeTitle("Unsaved Before Logout");

  await useAuthStore.getState().logout();
  const putIdx = sequence.findIndex((s) => s.startsWith("PUT /api/resumes/r1"));
  const logoutIdx = sequence.findIndex((s) => s === "POST /api/auth/logout");
  assert.ok(putIdx >= 0, "expected dirty resume PUT during logout");
  assert.ok(logoutIdx > putIdx, "expected PUT to finish before POST /api/auth/logout");
  assert.equal(useAuthStore.getState().status, "unauthenticated");

  // 3. 401 transitions authenticated -> unauthenticated
  useAuthStore.setState({
    user: { id: "u1", username: "alice", createdAt: "2026-01-01T00:00:00Z" },
    status: "authenticated",
    sessionExpired: false,
  });
  meStatus = 401;
  await useAuthStore.getState().checkAuth({ force: true });
  assert.equal(useAuthStore.getState().status, "unauthenticated");
  assert.equal(useAuthStore.getState().user, null);
});

test("resumes.ts enforces streaming 10MB cap, MAX_RESUMES_PER_USER, and handles conflicts cleanly", async (t) => {
  const prevDbPath = process.env.DATABASE_PATH;
  const prevJwtSecret = process.env.JWT_SECRET;
  const prevMaxResumes = process.env.MAX_RESUMES_PER_USER;
  const prevTrustProxy = process.env.TRUST_PROXY;
  const prevRateLimitDisabled = process.env.RATE_LIMIT_DISABLED;
  process.env.DATABASE_PATH = ":memory:";
  process.env.JWT_SECRET = "p1-reliability-test-secret-key-32-chars!";
  process.env.MAX_RESUMES_PER_USER = "2";
  delete process.env.RATE_LIMIT_DISABLED;
  resetJwtSecretCache();
  closeDb();

  t.after(() => {
    closeDb();
    resetJwtSecretCache();
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevMaxResumes === undefined) delete process.env.MAX_RESUMES_PER_USER;
    else process.env.MAX_RESUMES_PER_USER = prevMaxResumes;
    if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrustProxy;
    if (prevRateLimitDisabled === undefined) delete process.env.RATE_LIMIT_DISABLED;
    else process.env.RATE_LIMIT_DISABLED = prevRateLimitDisabled;
  });

  const challenge = await createCaptchaChallenge({ includeCodeForTest: true });
  const regResp = await handleRegisterRequest(
    new Request("http://localhost:3000/api/auth/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-nam-client-ip": "203.0.113.55",
      },
      body: JSON.stringify({
        username: "capuser",
        password: "StrongPass123!",
        confirmPassword: "StrongPass123!",
        captchaId: challenge.captchaId,
        captchaCode: challenge._codeForTest!.toLowerCase(),
      }),
    })
  );
  assert.equal(regResp.status, 201);
  const cookie = regResp.headers.get("set-cookie")!.split(";")[0];

  const req = (url: string, method: string, bodyObj: unknown) =>
    new Request(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify(bodyObj),
    });

  // 1. Streaming >10MB rejection
  const tooLarge = await handleCreateResume(
    new Request("http://localhost/api/resumes", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ title: "Huge", skillContent: "A".repeat(10 * 1024 * 1024 + 100) }),
    })
  );
  assert.equal(tooLarge.status, 413);
  const largeJson = (await tooLarge.json()) as { error?: string };
  assert.equal(largeJson.error, "payloadTooLarge");

  // 2. Per-user cap = 2 rejects 3rd create and 3rd upsert PUT
  const r1 = await handleCreateResume(req("http://localhost/api/resumes", "POST", { id: "r-1", title: "One" }));
  assert.equal(r1.status, 201);
  const r2 = await handleUpdateResume(req("http://localhost/api/resumes/r-2", "PUT", { title: "Two" }), "r-2");
  assert.equal(r2.status, 201);

  const r3Create = await handleCreateResume(req("http://localhost/api/resumes", "POST", { id: "r-3", title: "Three" }));
  assert.equal(r3Create.status, 403);
  assert.equal(((await r3Create.json()) as { error?: string }).error, "resumeLimitReached");

  const r3Put = await handleUpdateResume(req("http://localhost/api/resumes/r-3", "PUT", { title: "Three" }), "r-3");
  assert.equal(r3Put.status, 403);
  assert.equal(((await r3Put.json()) as { error?: string }).error, "resumeLimitReached");

  // Existing update still works within cap
  const r1Update = await handleUpdateResume(req("http://localhost/api/resumes/r-1", "PUT", { title: "One Updated" }), "r-1");
  assert.equal(r1Update.status, 200);
});
