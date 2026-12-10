import test from "node:test";
import assert from "node:assert/strict";
import { initialResumeState } from "@/config/initialResumeData";
import { useAuthStore } from "@/store/useAuthStore";
import { useAIConfigStore } from "@/store/useAIConfigStore";
import { useAIAssistantStore } from "@/store/useAIAssistantStore";
import {
  useResumeStore,
  flushResumeCloudSave,
  flushResumePersistence,
} from "@/store/useResumeStore";
import * as authStoreMod from "@/store/useAuthStore";
import * as resumeStoreMod from "@/store/useResumeStore";
import { closeDb } from "@/lib/server/db";
import { resetJwtSecretCache } from "@/lib/server/jwt";
import { createCaptchaChallenge } from "@/lib/server/captcha";
import { handleRegisterRequest } from "@/lib/server/auth";
import {
  handleCreateResume,
  handleGetResume,
  handleUpdateResume,
} from "@/lib/server/resumes";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeResume(id: string, title = `Resume ${id}`) {
  return {
    ...structuredClone(initialResumeState),
    id,
    title,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function setupWindow(t: test.TestContext) {
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  globalThis.window = globalThis as unknown as Window & typeof globalThis;
  t.after(() => {
    useResumeStore.getState().resetStore();
    useAuthStore.setState({
      user: null,
      status: "unauthenticated",
      sessionExpired: false,
    });
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
  });
}

test("Critical #8.1: multi-resume failure does not stick syncStatus in saving and retryCloudSync recovers", async (t) => {
  setupWindow(t);
  useResumeStore.getState().resetStore();

  const resumeA = makeResume("res-a", "Resume A");
  const resumeB = makeResume("res-b", "Resume B");

  let failA = true;
  const savedIds: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && url === "/api/resumes") {
      return Response.json({ resumes: [resumeA, resumeB] }, { status: 200 });
    }
    if (method === "PUT" && url.endsWith("/res-a")) {
      if (failA) return Response.json({ error: "serverError" }, { status: 500 });
      savedIds.push("res-a");
      return Response.json(
        { resume: { ...resumeA, updatedAt: "2026-01-02T00:00:00.000Z" } },
        { status: 200 }
      );
    }
    if (method === "PUT" && url.endsWith("/res-b")) {
      savedIds.push("res-b");
      return Response.json(
        { resume: { ...resumeB, updatedAt: "2026-01-02T00:00:00.000Z" } },
        { status: 200 }
      );
    }
    throw new Error(`Unexpected ${method} ${url}`);
  }) as typeof fetch;

  await useResumeStore.getState().loadResumes("u1");
  useResumeStore.getState().setActiveResume("res-a");
  useResumeStore.getState().updateResumeTitle("Resume A Edited");
  const okA = await flushResumeCloudSave("res-a");
  assert.equal(okA, false);
  assert.equal(useResumeStore.getState().syncStatus, "error");

  // Editing and saving Resume B succeeds, but Resume A is still failed -> MUST return to "error", NOT "saving"!
  useResumeStore.getState().setActiveResume("res-b");
  useResumeStore.getState().updateResumeTitle("Resume B Edited");
  const okB = await flushResumeCloudSave("res-b");
  assert.equal(okB, true);
  assert.equal(
    useResumeStore.getState().syncStatus,
    "error",
    "syncStatus must not stick in saving when another resume still failed"
  );

  // Forced loadResumes while Resume A is still failed must also keep syncStatus === "error"
  await useResumeStore.getState().loadResumes("u1", { force: true });
  assert.equal(useResumeStore.getState().syncStatus, "error");

  // Retrying cloud sync now succeeds for Resume A and transitions to "saved"
  failA = false;
  await useResumeStore.getState().retryCloudSync();
  assert.ok(savedIds.includes("res-a"));
  assert.equal(useResumeStore.getState().syncStatus, "saved");
  assert.equal(useResumeStore.getState().syncError, null);
});

test("Critical #8.2: pagehide keepalive dispatches immediately without waiting on stalled in-flight request, and beforeunload guards unsaved edits", async (t) => {
  setupWindow(t);
  useResumeStore.getState().resetStore();

  const resumeA = makeResume("res-keep", "Initial");
  const stalledPut = deferred<Response>();
  const requests: Array<{ keepalive: boolean; title?: string }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && url === "/api/resumes") {
      return Response.json({ resumes: [resumeA] }, { status: 200 });
    }
    if (method === "PUT") {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { title?: string };
      requests.push({ keepalive: Boolean(init?.keepalive), title: parsed.title });
      if (!init?.keepalive) {
        return stalledPut.promise;
      }
      return Response.json(
        { resume: { ...resumeA, title: parsed.title, updatedAt: "2026-01-02T00:00:00.000Z" } },
        { status: 200 }
      );
    }
    throw new Error(`Unexpected ${method} ${url}`);
  }) as typeof fetch;

  await useResumeStore.getState().loadResumes("u1");
  useResumeStore.getState().setActiveResume("res-keep");

  // Start an in-flight non-keepalive write that stalls
  useResumeStore.getState().updateResumeTitle("Stalled Edit");
  const stalledPromise = flushResumeCloudSave("res-keep");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].keepalive, false);

  // Newer small edit arrives while stalled write is still in flight
  useResumeStore.getState().updateResumeTitle("Final Pagehide Edit");

  // beforeunload must preventDefault while unsaved changes exist
  assert.equal(typeof (resumeStoreMod as Record<string, unknown>).handleBeforeUnload, "function");
  let prevented = false;
  const fakeEvent = {
    preventDefault: () => {
      prevented = true;
    },
    returnValue: undefined as unknown,
  };
  (resumeStoreMod as unknown as { handleBeforeUnload: (e: unknown) => boolean }).handleBeforeUnload(
    fakeEvent
  );
  assert.equal(prevented, true, "beforeunload must warn when unsaved changes exist");

  // pagehide keepalive flush MUST fire immediately (synchronously) without waiting on stalledPut!
  flushResumePersistence({ keepalive: true });
  assert.equal(requests.length, 2, "keepalive request must dispatch immediately during pagehide");
  assert.equal(requests[1].keepalive, true);
  assert.equal(requests[1].title, "Final Pagehide Edit");

  // Clean up stalled promise
  stalledPut.resolve(Response.json({ resume: resumeA }, { status: 200 }));
  await stalledPromise;
});

test("Critical #8.3: cross-tab account switch resets resume, AI config, and AI assistant stores immediately", async (t) => {
  setupWindow(t);
  useResumeStore.getState().resetStore();

  useAuthStore.setState({
    user: { id: "user-a", username: "alice", createdAt: "2026-01-01T00:00:00Z" },
    status: "authenticated",
    sessionExpired: false,
  });
  useResumeStore.setState({
    resumes: { "priv-a": makeResume("priv-a", "Alice Private Resume") },
    activeResumeId: "priv-a",
    activeResume: makeResume("priv-a", "Alice Private Resume"),
    isLoaded: true,
    loadedUserId: "user-a",
  });
  useAIConfigStore.getState().saveModel({
    id: "alice-key",
    provider: "openai",
    protocol: "chat-completions",
    name: "Alice Key",
    apiKey: "sk-alice-secret",
    model: "gpt-4o",
    baseUrl: "https://api.openai.com/v1",
  });
  useAIAssistantStore.setState({
    isOpen: true,
    jobDescription: "Alice secret JD",
  });

  const applyExternalAuthSync = (
    authStoreMod as unknown as {
      applyExternalAuthSync?: (msg: unknown) => void;
    }
  ).applyExternalAuthSync;
  assert.equal(typeof applyExternalAuthSync, "function", "applyExternalAuthSync must be exported");

  // Another tab logs in as User B
  applyExternalAuthSync!({
    type: "login",
    senderId: "other-tab-id",
    ts: Date.now(),
    user: { id: "user-b", username: "bob", createdAt: "2026-01-02T00:00:00Z" },
  });

  assert.equal(useAuthStore.getState().user?.id, "user-b");
  assert.equal(useAuthStore.getState().status, "authenticated");
  assert.deepEqual(useResumeStore.getState().resumes, {});
  assert.equal(useResumeStore.getState().activeResume, null);
  assert.equal(useAIConfigStore.getState().models.length, 0);
  assert.equal(useAIAssistantStore.getState().isOpen, false);
  assert.equal(useAIAssistantStore.getState().jobDescription, "");
});

test("Critical #8.3 + Important #10.4: optimistic concurrency conflict (409) and 403/413 error codes propagate to syncError", async (t) => {
  setupWindow(t);
  useResumeStore.getState().resetStore();

  const resume = makeResume("res-lock", "V1");
  resume.updatedAt = "2026-01-01T10:00:00.000Z";
  const sentBodies: Array<Record<string, unknown>> = [];
  let putMode: "ok" | "conflict" | "limit" | "large" = "ok";

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && url === "/api/resumes") {
      return Response.json({ resumes: [resume] }, { status: 200 });
    }
    if (method === "PUT") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sentBodies.push(body);
      if (putMode === "ok") {
        return Response.json(
          { resume: { ...body, updatedAt: "2026-01-01T10:05:00.000Z" } },
          { status: 200 }
        );
      }
      if (putMode === "conflict") {
        return Response.json(
          { error: "conflict", serverUpdatedAt: "2026-01-01T10:06:00.000Z" },
          { status: 409 }
        );
      }
      if (putMode === "limit") {
        return Response.json({ error: "resumeLimitReached" }, { status: 403 });
      }
      return Response.json({ error: "payloadTooLarge" }, { status: 413 });
    }
    throw new Error(`Unexpected ${method} ${url}`);
  }) as typeof fetch;

  await useResumeStore.getState().loadResumes("u1");
  useResumeStore.getState().setActiveResume("res-lock");

  // 1. Normal PUT sends expectedUpdatedAt from loadResumes and advances it from response
  useResumeStore.getState().updateResumeTitle("V2");
  assert.equal(await flushResumeCloudSave("res-lock"), true);
  assert.equal(sentBodies[0].expectedUpdatedAt, "2026-01-01T10:00:00.000Z");

  // 2. Next PUT uses the newly acknowledged server updatedAt; 409 surfaces syncError="conflict"
  putMode = "conflict";
  useResumeStore.getState().updateResumeTitle("V3");
  assert.equal(await flushResumeCloudSave("res-lock"), false);
  assert.equal(sentBodies[1].expectedUpdatedAt, "2026-01-01T10:05:00.000Z");
  assert.equal(useResumeStore.getState().syncStatus, "error");
  assert.equal(useResumeStore.getState().syncError, "conflict");

  // 3. 403 resumeLimitReached surfaces exact error code
  putMode = "limit";
  useResumeStore.getState().updateResumeTitle("V4");
  assert.equal(await flushResumeCloudSave("res-lock"), false);
  assert.equal(useResumeStore.getState().syncError, "resumeLimitReached");

  // 4. 413 payloadTooLarge surfaces exact error code
  putMode = "large";
  useResumeStore.getState().updateResumeTitle("V5");
  assert.equal(await flushResumeCloudSave("res-lock"), false);
  assert.equal(useResumeStore.getState().syncError, "payloadTooLarge");
});

test("Critical #8.4: legacy localStorage migration reads old formats, deduplicates, migrates, and clears only on full success", async () => {
  const mod = await import("@/store/legacyResumeMigration");
  const store = new Map<string, string>();
  const rLegacy = makeResume("legacy-1", "Legacy Monolith Resume");
  rLegacy.updatedAt = "2025-12-01T00:00:00.000Z";
  const rSplitOld = makeResume("legacy-1", "Legacy Split Newer Resume");
  rSplitOld.updatedAt = "2025-12-10T00:00:00.000Z";
  const rSplit2 = makeResume("legacy-2", "Legacy Split Two");

  store.set(
    "resume-storage",
    JSON.stringify({ state: { resumes: { "legacy-1": rLegacy }, activeResumeId: "legacy-1" }, version: 0 })
  );
  store.set(
    "magic-resume-index",
    JSON.stringify({ ids: ["legacy-1", "legacy-2"], activeResumeId: "legacy-2", version: 1 })
  );
  store.set("magic-resume-doc:legacy-1", JSON.stringify(rSplitOld));
  store.set("magic-resume-doc:legacy-2", JSON.stringify(rSplit2));

  const mockStorage = {
    get length() {
      return store.size;
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };

  const discovered = mod.readLegacyLocalResumes(mockStorage);
  assert.equal(discovered.length, 2);
  const deduped1 = discovered.find((r) => r.id === "legacy-1");
  assert.equal(deduped1?.title, "Legacy Split Newer Resume");

  // Partial failure must NOT clear legacy localStorage
  const partial = await mod.migrateLegacyResumesToCloud({
    resumes: discovered,
    existingCloudIds: new Set<string>(),
    uploadResume: async (resume) => {
      if (resume.id === "legacy-2") return { ok: false, error: "serverError" };
      return { ok: true, resume };
    },
    onClearLegacy: () => mod.clearLegacyLocalResumes(mockStorage),
  });
  assert.equal(partial.imported.length, 1);
  assert.equal(partial.failed.length, 1);
  assert.ok(store.has("magic-resume-doc:legacy-2"), "legacy storage must remain on partial failure");

  // Full success clears legacy localStorage
  const full = await mod.migrateLegacyResumesToCloud({
    resumes: discovered,
    existingCloudIds: new Set(["legacy-1"]),
    uploadResume: async (resume) => ({ ok: true, resume }),
    onClearLegacy: () => mod.clearLegacyLocalResumes(mockStorage),
  });
  assert.equal(full.skipped, 1);
  assert.equal(full.imported.length, 1);
  assert.equal(full.failed.length, 0);
  assert.equal(store.has("resume-storage"), false);
  assert.equal(store.has("magic-resume-index"), false);
  assert.equal(store.has("magic-resume-doc:legacy-2"), false);

  // Dismissal is scoped per user
  assert.equal(mod.isLegacyMigrationDismissed("user-a", mockStorage), false);
  mod.dismissLegacyMigration("user-a", mockStorage);
  assert.equal(mod.isLegacyMigrationDismissed("user-a", mockStorage), true);
  assert.equal(mod.isLegacyMigrationDismissed("user-b", mockStorage), false);
});

test("Important #3: stale checkAuth response cannot overwrite newer login and logout tracks isLoggingOut flag", async (t) => {
  setupWindow(t);
  useAuthStore.setState({ user: null, status: "idle", sessionExpired: false });

  const slowMe = deferred<Response>();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/auth/me") return slowMe.promise;
    if (url === "/api/auth/login") {
      return Response.json(
        { user: { id: "u-fresh", username: "fresh", createdAt: "2026-01-01T00:00:00Z" } },
        { status: 200 }
      );
    }
    if (url === "/api/auth/logout") {
      return Response.json({ ok: true }, { status: 200 });
    }
    throw new Error(`Unexpected ${url}`);
  }) as typeof fetch;

  // Start slow checkAuth
  const mePromise = useAuthStore.getState().checkAuth();
  await new Promise((r) => setTimeout(r, 0));

  // User logs in while checkAuth is still in flight
  const loginResult = await useAuthStore.getState().login("fresh", "Password123");
  assert.equal(loginResult.ok, true);
  assert.equal(useAuthStore.getState().status, "authenticated");
  assert.equal(useAuthStore.getState().user?.id, "u-fresh");

  // Now stale /api/auth/me resolves with 401 -> MUST NOT log user out!
  slowMe.resolve(Response.json({ error: "unauthorized" }, { status: 401 }));
  await mePromise;
  assert.equal(useAuthStore.getState().status, "authenticated");
  assert.equal(useAuthStore.getState().user?.id, "u-fresh");

  // Logout with keepLoggingOut keeps isLoggingOut=true through unauthenticated transition
  const logoutWithOpts = useAuthStore.getState().logout as (opts?: {
    keepLoggingOut?: boolean;
  }) => Promise<void>;
  await logoutWithOpts({ keepLoggingOut: true });
  assert.equal(useAuthStore.getState().status, "unauthenticated");
  assert.equal(
    (useAuthStore.getState() as unknown as { isLoggingOut?: boolean }).isLoggingOut,
    true
  );
  (useAuthStore.getState() as unknown as { clearLoggingOut: () => void }).clearLoggingOut();
  assert.equal(
    (useAuthStore.getState() as unknown as { isLoggingOut?: boolean }).isLoggingOut,
    false
  );
});

test("Important #10: loadResumeById returns structured status without hijacking activeResume; deleteResume prevents resurrection and supports retry; null guards prevent crashes", async (t) => {
  setupWindow(t);
  useResumeStore.getState().resetStore();

  const resumeA = makeResume("res-a", "A");
  const resumeB = makeResume("res-b", "B");
  const slowA = deferred<Response>();

  let deleteShouldFail = true;
  let deleteAttempts = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && url.endsWith("/res-a")) return slowA.promise;
    if (method === "GET" && url.endsWith("/res-b")) {
      return Response.json({ resume: resumeB }, { status: 200 });
    }
    if (method === "GET" && url.endsWith("/res-missing")) {
      return Response.json({ error: "notFound" }, { status: 404 });
    }
    if (method === "GET" && url.endsWith("/res-500")) {
      return Response.json({ error: "serverError" }, { status: 500 });
    }
    if (method === "GET" && url === "/api/resumes") {
      return Response.json({ resumes: [resumeB] }, { status: 200 });
    }
    if (method === "DELETE" && url.endsWith("/res-b")) {
      deleteAttempts += 1;
      if (deleteShouldFail) {
        return Response.json({ error: "serverError" }, { status: 500 });
      }
      return Response.json({ ok: true, id: "res-b" }, { status: 200 });
    }
    throw new Error(`Unexpected ${method} ${url}`);
  }) as typeof fetch;

  // 1. Slow loadResumeById(A) resolving after B is loaded and active MUST NOT overwrite activeResumeId!
  const pA = useResumeStore.getState().loadResumeById("res-a") as unknown as Promise<{
    status: string;
    resume?: unknown;
  }>;
  const rB = (await useResumeStore.getState().loadResumeById("res-b")) as unknown as {
    status: string;
    resume?: { id: string };
  };
  assert.equal(rB.status, "loaded");
  useResumeStore.getState().setActiveResume("res-b");

  slowA.resolve(Response.json({ resume: resumeA }, { status: 200 }));
  const rA = await pA;
  assert.equal(rA.status, "loaded");
  assert.equal(
    useResumeStore.getState().activeResumeId,
    "res-b",
    "slow loadResumeById(A) must not hijack activeResumeId"
  );

  // 2. 404 vs 500 produce distinct structured results
  const missing = (await useResumeStore.getState().loadResumeById("res-missing")) as unknown as {
    status: string;
  };
  assert.equal(missing.status, "notFound");
  const serverErr = (await useResumeStore.getState().loadResumeById("res-500")) as unknown as {
    status: string;
  };
  assert.equal(serverErr.status, "error");

  // 3. In-flight deleteResume prevents concurrent loadResumes from resurrecting deleted resume
  const delGate = deferred<Response>();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "DELETE" && url.endsWith("/res-b")) {
      deleteAttempts += 1;
      return delGate.promise;
    }
    if (method === "GET" && url === "/api/resumes") {
      return Response.json({ resumes: [resumeA, resumeB] }, { status: 200 });
    }
    throw new Error(`Unexpected ${method} ${url}`);
  }) as typeof fetch;

  useResumeStore.getState().deleteResume(resumeB);
  await useResumeStore.getState().loadResumes("u1", { force: true });
  assert.equal(
    useResumeStore.getState().resumes["res-b"],
    undefined,
    "loadResumes must not resurrect a resume with an in-flight delete"
  );

  // If DELETE fails, resume rolls back AND retryCloudSync retries the DELETE
  delGate.resolve(Response.json({ error: "serverError" }, { status: 500 }));
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(useResumeStore.getState().resumes["res-b"]);
  assert.equal(useResumeStore.getState().syncStatus, "error");

  deleteShouldFail = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method === "DELETE" && String(input).endsWith("/res-b")) {
      deleteAttempts += 1;
      return Response.json({ ok: true, id: "res-b" }, { status: 200 });
    }
    throw new Error(`Unexpected ${method} ${String(input)}`);
  }) as typeof fetch;

  const attemptsBeforeRetry = deleteAttempts;
  await useResumeStore.getState().retryCloudSync();
  assert.equal(deleteAttempts, attemptsBeforeRetry + 1);
  assert.equal(useResumeStore.getState().resumes["res-b"], undefined);
  assert.equal(useResumeStore.getState().syncStatus, "saved");

  // 4. Null guards: missing active resume or undefined optional arrays must not throw
  useResumeStore.setState({
    resumes: {
      sparse: {
        ...makeResume("sparse"),
        education: undefined as unknown as never[],
        experience: undefined as unknown as never[],
        projects: undefined as unknown as never[],
        certificates: undefined as unknown as never[],
        customData: undefined as unknown as Record<string, never[]>,
      },
    },
    activeResumeId: "does-not-exist",
    activeResume: null,
  });

  assert.doesNotThrow(() => {
    const s = useResumeStore.getState();
    s.updateEducation({ id: "e1", school: "X", major: "", degree: "", startDate: "", endDate: "", description: "", visible: true });
    s.deleteEducation("e1");
    s.updateExperience({ id: "x1", company: "X", position: "", date: "", details: "", visible: true });
    s.deleteExperience("x1");
    s.updateProjects({ id: "p1", name: "X", role: "", date: "", description: "", visible: true });
    s.deleteProject("p1");
    s.reorderSections([]);
    s.toggleSectionVisibility("skills");
    s.createCustomSection({ id: "custom-1", title: "C", icon: "Star", enabled: true, order: 9 });
    s.updateCustomData("custom-1", []);
    s.removeCustomData("custom-1");
    s.addCustomItem("custom-1");
    s.updateCustomItem("custom-1", "i1", { title: "Updated" });
    s.removeCustomItem("custom-1", "i1");
    s.addCertificate({ id: "c1", url: "data:image/png;base64,AA==" });
    s.updateCertificate("c1", { url: "data:image/png;base64,BB==" });
    s.removeCertificate("c1");
    s.setTemplate("classic");
  });

  useResumeStore.getState().setActiveResume("sparse");
  assert.doesNotThrow(() => {
    const s = useResumeStore.getState();
    s.addCertificate({ id: "c1", url: "data:image/png;base64,AA==" });
    s.updateCertificate("c1", { url: "data:image/png;base64,BB==" });
    s.removeCertificate("c1");
    s.updateCustomItem("custom-missing", "i1", { title: "Safe" });
    s.removeCustomItem("custom-missing", "i1");
  });
});

test("Critical #8.3 + Minor #1 server resumes.ts: optimistic locking, no cross-user ID probe, ISO validation, top-level validation, and per-user storage quota", async (t) => {
  const prevDb = process.env.DATABASE_PATH;
  const prevJwt = process.env.JWT_SECRET;
  const prevQuota = process.env.MAX_USER_RESUMES_STORAGE_BYTES;
  const prevRateLimit = process.env.RATE_LIMIT_DISABLED;
  process.env.DATABASE_PATH = ":memory:";
  process.env.JWT_SECRET = "batch3-server-resumes-test-secret-32-chars!";
  process.env.MAX_USER_RESUMES_STORAGE_BYTES = "4096";
  process.env.RATE_LIMIT_DISABLED = "true";
  resetJwtSecretCache();
  closeDb();

  t.after(() => {
    closeDb();
    resetJwtSecretCache();
    if (prevDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDb;
    if (prevJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwt;
    if (prevQuota === undefined) delete process.env.MAX_USER_RESUMES_STORAGE_BYTES;
    else process.env.MAX_USER_RESUMES_STORAGE_BYTES = prevQuota;
    if (prevRateLimit === undefined) delete process.env.RATE_LIMIT_DISABLED;
    else process.env.RATE_LIMIT_DISABLED = prevRateLimit;
  });

  const register = async (username: string) => {
    const c = await createCaptchaChallenge({ includeCodeForTest: true });
    const res = await handleRegisterRequest(
      new Request("http://localhost:3000/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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
  };

  const cookieA = await register("lock_user_a");
  const cookieB = await register("lock_user_b");

  // 1. Invalid top-level resume data rejected with 400
  const badShape = await handleCreateResume(
    new Request("http://localhost:3000/api/resumes", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ foo: "not-a-resume", basic: "wrong-type" }),
    })
  );
  assert.equal(badShape.status, 400);
  assert.equal(((await badShape.json()) as { error: string }).error, "invalidResumeData");

  // 2. Create with bogus createdAt/updatedAt sanitizes to valid ISO timestamps
  const createA = await handleCreateResume(
    new Request("http://localhost:3000/api/resumes", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({
        id: "shared-id-probe",
        title: "Alpha Original",
        createdAt: "9999-not-iso",
        updatedAt: "not-a-date",
      }),
    })
  );
  assert.equal(createA.status, 201);
  const bodyA = (await createA.json()) as {
    resume: { id: string; createdAt: string; updatedAt: string };
  };
  assert.match(bodyA.resume.createdAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(bodyA.resume.updatedAt, /^\d{4}-\d{2}-\d{2}T/);

  // 3. Cross-user POST with existing ID generates a new UUID instead of leaking 403
  const createB = await handleCreateResume(
    new Request("http://localhost:3000/api/resumes", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieB },
      body: JSON.stringify({
        id: "shared-id-probe",
        title: "Beta Copy",
      }),
    })
  );
  assert.equal(createB.status, 201);
  const bodyB = (await createB.json()) as { resume: { id: string; title: string } };
  assert.notEqual(bodyB.resume.id, "shared-id-probe");

  // User A's original resume is untouched
  const checkA = await handleGetResume(
    new Request("http://localhost:3000/api/resumes/shared-id-probe", {
      headers: { Cookie: cookieA },
    }),
    "shared-id-probe"
  ).json();
  assert.equal((checkA as { resume: { title: string } }).resume.title, "Alpha Original");

  // 4. Optimistic locking rejects stale expectedUpdatedAt with 409 conflict
  const stalePut = await handleUpdateResume(
    new Request("http://localhost:3000/api/resumes/shared-id-probe", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({
        title: "Stale Overwrite",
        expectedUpdatedAt: "2020-01-01T00:00:00.000Z",
      }),
    }),
    "shared-id-probe"
  );
  assert.equal(stalePut.status, 409);
  const conflictBody = (await stalePut.json()) as { error: string; serverUpdatedAt?: string };
  assert.equal(conflictBody.error, "conflict");
  assert.equal(conflictBody.serverUpdatedAt, bodyA.resume.updatedAt);

  // Matching expectedUpdatedAt succeeds
  const validPut = await handleUpdateResume(
    new Request("http://localhost:3000/api/resumes/shared-id-probe", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({
        title: "Fresh Update",
        expectedUpdatedAt: bodyA.resume.updatedAt,
      }),
    }),
    "shared-id-probe"
  );
  assert.equal(validPut.status, 200);

  // 5. Total per-user storage quota rejects oversized aggregate writes with 413 storageQuotaExceeded
  const quotaResp = await handleCreateResume(
    new Request("http://localhost:3000/api/resumes", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({
        title: "Quota Exceeder",
        skillContent: "X".repeat(4200),
      }),
    })
  );
  assert.equal(quotaResp.status, 413);
  assert.equal(((await quotaResp.json()) as { error: string }).error, "storageQuotaExceeded");
});
