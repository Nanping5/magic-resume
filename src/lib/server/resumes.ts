import { randomUUID } from "node:crypto";
import type { ResumeData } from "@/types/resume";
import { ResumeImportError } from "../resume-import-schema";
import { readLimitedJson } from "./ai-request";
import { getDb } from "./db";
import { authenticateRequest } from "./auth";
import { enforceRateLimit, getRateLimitPolicies } from "./rate-limit";

const MAX_RESUME_PAYLOAD_BYTES = 10 * 1024 * 1024; // 10 MB per resume document
const DEFAULT_MAX_RESUMES_PER_USER = 100;
const DEFAULT_MAX_USER_STORAGE_BYTES = 50 * 1024 * 1024; // 50 MB total per user
const RESUME_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

const KNOWN_RESUME_KEYS = new Set([
  "id",
  "title",
  "templateId",
  "basic",
  "education",
  "experience",
  "projects",
  "customData",
  "skillContent",
  "selfEvaluationContent",
  "menuSections",
  "globalSettings",
  "styleSettings",
  "certificates",
  "activeSection",
  "draggingProjectId",
  "createdAt",
  "updatedAt",
]);

function getMaxResumesPerUser(): number {
  const raw = process.env.MAX_RESUMES_PER_USER?.trim();
  if (!raw) return DEFAULT_MAX_RESUMES_PER_USER;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_MAX_RESUMES_PER_USER;
}

function getMaxUserStorageBytes(): number {
  const raw = process.env.MAX_USER_RESUMES_STORAGE_BYTES?.trim();
  if (!raw) return DEFAULT_MAX_USER_STORAGE_BYTES;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.floor(parsed)
    : DEFAULT_MAX_USER_STORAGE_BYTES;
}

function normalizeIsoTimestamp(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!ISO_TIMESTAMP_PATTERN.test(trimmed)) return fallback;
  return Number.isNaN(Date.parse(trimmed)) ? fallback : trimmed;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isValidResumePayloadStructure(payload: Record<string, unknown>): boolean {
  const keys = Object.keys(payload);
  const hasKnownKey = keys.some(
    (key) => key !== "id" && key !== "expectedUpdatedAt" && KNOWN_RESUME_KEYS.has(key)
  );
  if (!hasKnownKey) return false;

  if (payload.title !== undefined && (typeof payload.title !== "string" || payload.title.length > 500)) {
    return false;
  }
  if (
    payload.templateId !== undefined &&
    payload.templateId !== null &&
    (typeof payload.templateId !== "string" || payload.templateId.length > 128)
  ) {
    return false;
  }
  if (payload.basic !== undefined && !isPlainObject(payload.basic)) return false;
  if (payload.globalSettings !== undefined && !isPlainObject(payload.globalSettings)) return false;
  if (payload.styleSettings !== undefined && !isPlainObject(payload.styleSettings)) return false;
  if (payload.customData !== undefined && !isPlainObject(payload.customData)) return false;
  if (payload.education !== undefined && !Array.isArray(payload.education)) return false;
  if (payload.experience !== undefined && !Array.isArray(payload.experience)) return false;
  if (payload.projects !== undefined && !Array.isArray(payload.projects)) return false;
  if (payload.menuSections !== undefined && !Array.isArray(payload.menuSections)) return false;
  if (payload.certificates !== undefined && !Array.isArray(payload.certificates)) return false;
  if (payload.skillContent !== undefined && typeof payload.skillContent !== "string") return false;
  if (
    payload.selfEvaluationContent !== undefined &&
    typeof payload.selfEvaluationContent !== "string"
  ) {
    return false;
  }
  return true;
}

function getUserStorageBytes(userId: string, excludeResumeId?: string): number {
  const db = getDb();
  const row = (excludeResumeId
    ? db
        .prepare(
          `SELECT COALESCE(SUM(LENGTH(CAST(data_json AS BLOB))), 0) as total
           FROM resumes
           WHERE user_id = ? AND id != ?`
        )
        .get(userId, excludeResumeId)
    : db
        .prepare(
          `SELECT COALESCE(SUM(LENGTH(CAST(data_json AS BLOB))), 0) as total
           FROM resumes
           WHERE user_id = ?`
        )
        .get(userId)) as { total?: number } | undefined;
  return Number(row?.total ?? 0);
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /UNIQUE constraint failed/i.test(error.message)
  );
}

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
  Pragma: "no-cache",
};

function jsonNoStore(body: unknown, status = 200) {
  return Response.json(body, { status, headers: NO_STORE_HEADERS });
}

function unauthorized() {
  return jsonNoStore({ error: "unauthorized" }, 401);
}

function isValidResumeId(id: unknown): id is string {
  return typeof id === "string" && RESUME_ID_PATTERN.test(id);
}

async function parseResumeBody(request: Request): Promise<{
  ok: true;
  data: Record<string, unknown>;
} | {
  ok: false;
  response: Response;
}> {
  try {
    const parsed = await readLimitedJson(request, MAX_RESUME_PAYLOAD_BYTES);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, response: jsonNoStore({ error: "invalidResumeData" }, 400) };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch (error) {
    if (error instanceof ResumeImportError && error.status === 413) {
      return { ok: false, response: jsonNoStore({ error: "payloadTooLarge" }, 413) };
    }
    return { ok: false, response: jsonNoStore({ error: "invalidJson" }, 400) };
  }
}

function parseStoredResume(row: {
  id: string;
  title: string;
  template_id: string | null;
  data_json: string;
  created_at: string;
  updated_at: string;
}): ResumeData | null {
  try {
    const parsed = JSON.parse(row.data_json) as ResumeData;
    return {
      ...parsed,
      id: row.id,
      title: parsed.title ?? row.title,
      templateId: parsed.templateId ?? row.template_id ?? undefined,
      createdAt: parsed.createdAt || row.created_at,
      updatedAt: row.updated_at || parsed.updatedAt,
    };
  } catch {
    return null;
  }
}

export function listUserResumes(userId: string): ResumeData[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, title, template_id, data_json, created_at, updated_at
       FROM resumes
       WHERE user_id = ?
       ORDER BY updated_at DESC, created_at DESC`
    )
    .all(userId) as Array<{
    id: string;
    title: string;
    template_id: string | null;
    data_json: string;
    created_at: string;
    updated_at: string;
  }>;

  const results: ResumeData[] = [];
  for (const row of rows) {
    const resume = parseStoredResume(row);
    if (resume) results.push(resume);
  }
  return results;
}

export function getUserResume(userId: string, resumeId: string): ResumeData | null {
  if (!isValidResumeId(resumeId)) return null;
  const db = getDb();
  const row = db
    .prepare(
      `SELECT id, title, template_id, data_json, created_at, updated_at
       FROM resumes
       WHERE id = ? AND user_id = ?`
    )
    .get(resumeId, userId) as
    | {
        id: string;
        title: string;
        template_id: string | null;
        data_json: string;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  return row ? parseStoredResume(row) : null;
}

export function handleListResumes(request: Request): Response {
  const auth = authenticateRequest(request);
  if (!auth) return unauthorized();
  const blocked = enforceRateLimit(request, getRateLimitPolicies().resumeRead, auth.user.id);
  if (blocked) return blocked;

  const resumes = listUserResumes(auth.user.id);
  return jsonNoStore({ resumes }, 200);
}

export async function handleCreateResume(request: Request): Promise<Response> {
  const auth = authenticateRequest(request);
  if (!auth) return unauthorized();
  const blocked = enforceRateLimit(request, getRateLimitPolicies().resumeWrite, auth.user.id);
  if (blocked) return blocked;

  const parsed = await parseResumeBody(request);
  if (!parsed.ok) return parsed.response;

  const { expectedUpdatedAt: _ignoredExpected, ...payload } = parsed.data;
  if (!isValidResumePayloadStructure(payload)) {
    return jsonNoStore({ error: "invalidResumeData" }, 400);
  }

  const now = new Date().toISOString();
  let id = isValidResumeId(payload.id) ? payload.id : randomUUID();
  const db = getDb();

  // Check if this ID already exists. Never reveal cross-user ownership (403 probe):
  // silently allocate a fresh UUID if another user already holds this ID.
  const existing = db
    .prepare("SELECT user_id FROM resumes WHERE id = ?")
    .get(id) as { user_id: string } | undefined;

  if (existing) {
    if (existing.user_id !== auth.user.id) {
      id = randomUUID();
    } else {
      return jsonNoStore({ error: "resumeAlreadyExists" }, 409);
    }
  }

  const countRow = db
    .prepare("SELECT COUNT(*) as total FROM resumes WHERE user_id = ?")
    .get(auth.user.id) as { total: number } | undefined;
  if ((countRow?.total ?? 0) >= getMaxResumesPerUser()) {
    return jsonNoStore({ error: "resumeLimitReached" }, 403);
  }

  const title =
    typeof payload.title === "string" && payload.title.trim()
      ? payload.title.trim()
      : "未命名简历";
  const templateId =
    typeof payload.templateId === "string" ? payload.templateId : null;
  const createdAt = normalizeIsoTimestamp(payload.createdAt, now);
  const updatedAt = normalizeIsoTimestamp(payload.updatedAt, now);

  const resumeToStore: Record<string, unknown> = {
    ...payload,
    id,
    title,
    createdAt,
    updatedAt,
  };
  if (templateId !== null) {
    resumeToStore.templateId = templateId;
  }

  const dataJson = JSON.stringify(resumeToStore);
  const incomingBytes = Buffer.byteLength(dataJson, "utf8");
  if (getUserStorageBytes(auth.user.id) + incomingBytes > getMaxUserStorageBytes()) {
    return jsonNoStore({ error: "storageQuotaExceeded" }, 413);
  }

  try {
    db.prepare(
      `INSERT INTO resumes (id, user_id, title, template_id, data_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, auth.user.id, title, templateId, dataJson, createdAt, updatedAt);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const winner = db
        .prepare("SELECT user_id FROM resumes WHERE id = ?")
        .get(id) as { user_id: string } | undefined;
      if (winner && winner.user_id === auth.user.id) {
        return jsonNoStore({ error: "resumeAlreadyExists" }, 409);
      }
      // Cross-user concurrent collision: retry once with fresh UUID
      id = randomUUID();
      resumeToStore.id = id;
      const retryJson = JSON.stringify(resumeToStore);
      db.prepare(
        `INSERT INTO resumes (id, user_id, title, template_id, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(id, auth.user.id, title, templateId, retryJson, createdAt, updatedAt);
    } else {
      throw error;
    }
  }

  return jsonNoStore({ resume: resumeToStore }, 201);
}

export function handleGetResume(request: Request, resumeId: string): Response {
  const auth = authenticateRequest(request);
  if (!auth) return unauthorized();
  const blocked = enforceRateLimit(request, getRateLimitPolicies().resumeRead, auth.user.id);
  if (blocked) return blocked;

  if (!isValidResumeId(resumeId)) {
    return jsonNoStore({ error: "notFound" }, 404);
  }

  const resume = getUserResume(auth.user.id, resumeId);
  if (!resume) {
    return jsonNoStore({ error: "notFound" }, 404);
  }

  return jsonNoStore({ resume }, 200);
}

export async function handleUpdateResume(
  request: Request,
  resumeId: string
): Promise<Response> {
  const auth = authenticateRequest(request);
  if (!auth) return unauthorized();
  const blocked = enforceRateLimit(request, getRateLimitPolicies().resumeWrite, auth.user.id);
  if (blocked) return blocked;

  if (!isValidResumeId(resumeId)) {
    return jsonNoStore({ error: "invalidResumeId" }, 400);
  }

  const parsed = await parseResumeBody(request);
  if (!parsed.ok) return parsed.response;

  const { expectedUpdatedAt: rawExpectedUpdatedAt, ...payload } = parsed.data;
  if (!isValidResumePayloadStructure(payload)) {
    return jsonNoStore({ error: "invalidResumeData" }, 400);
  }
  const expectedUpdatedAt =
    typeof rawExpectedUpdatedAt === "string" && rawExpectedUpdatedAt.trim()
      ? rawExpectedUpdatedAt.trim()
      : null;

  const db = getDb();
  const existing = db
    .prepare("SELECT id, user_id, created_at, updated_at FROM resumes WHERE id = ?")
    .get(resumeId) as
    | { id: string; user_id: string; created_at: string; updated_at: string }
    | undefined;

  if (existing && existing.user_id !== auth.user.id) {
    // Never reveal or allow modifying another user's resume
    return jsonNoStore({ error: "notFound" }, 404);
  }

  if (existing && expectedUpdatedAt && existing.updated_at !== expectedUpdatedAt) {
    return jsonNoStore(
      { error: "conflict", serverUpdatedAt: existing.updated_at },
      409
    );
  }

  const now = new Date().toISOString();
  const title =
    typeof payload.title === "string" && payload.title.trim()
      ? payload.title.trim()
      : "未命名简历";
  const templateId =
    typeof payload.templateId === "string" ? payload.templateId : null;
  const createdAt =
    existing?.created_at || normalizeIsoTimestamp(payload.createdAt, now);
  const updatedAt = now;

  const resumeToStore: Record<string, unknown> = {
    ...payload,
    id: resumeId,
    title,
    createdAt,
    updatedAt,
  };
  if (templateId !== null) {
    resumeToStore.templateId = templateId;
  }

  const dataJson = JSON.stringify(resumeToStore);
  const incomingBytes = Buffer.byteLength(dataJson, "utf8");
  if (
    getUserStorageBytes(auth.user.id, existing ? resumeId : undefined) + incomingBytes >
    getMaxUserStorageBytes()
  ) {
    return jsonNoStore({ error: "storageQuotaExceeded" }, 413);
  }

  if (existing) {
    const updateResult = expectedUpdatedAt
      ? db
          .prepare(
            `UPDATE resumes
             SET title = ?, template_id = ?, data_json = ?, updated_at = ?
             WHERE id = ? AND user_id = ? AND updated_at = ?`
          )
          .run(
            title,
            templateId,
            dataJson,
            updatedAt,
            resumeId,
            auth.user.id,
            expectedUpdatedAt
          )
      : db
          .prepare(
            `UPDATE resumes
             SET title = ?, template_id = ?, data_json = ?, updated_at = ?
             WHERE id = ? AND user_id = ?`
          )
          .run(title, templateId, dataJson, updatedAt, resumeId, auth.user.id);

    if (Number(updateResult.changes) === 0 && expectedUpdatedAt) {
      const latest = db
        .prepare("SELECT updated_at FROM resumes WHERE id = ? AND user_id = ?")
        .get(resumeId, auth.user.id) as { updated_at: string } | undefined;
      return jsonNoStore(
        { error: "conflict", serverUpdatedAt: latest?.updated_at },
        409
      );
    }
    return jsonNoStore({ resume: resumeToStore }, 200);
  }

  const countRow = db
    .prepare("SELECT COUNT(*) as total FROM resumes WHERE user_id = ?")
    .get(auth.user.id) as { total: number } | undefined;
  if ((countRow?.total ?? 0) >= getMaxResumesPerUser()) {
    return jsonNoStore({ error: "resumeLimitReached" }, 403);
  }

  try {
    db.prepare(
      `INSERT INTO resumes (id, user_id, title, template_id, data_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(resumeId, auth.user.id, title, templateId, dataJson, createdAt, updatedAt);
    return jsonNoStore({ resume: resumeToStore }, 201);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const winner = db
        .prepare("SELECT user_id FROM resumes WHERE id = ?")
        .get(resumeId) as { user_id: string } | undefined;
      if (winner && winner.user_id !== auth.user.id) {
        return jsonNoStore({ error: "notFound" }, 404);
      }
      if (winner) {
        db.prepare(
          `UPDATE resumes
           SET title = ?, template_id = ?, data_json = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`
        ).run(title, templateId, dataJson, updatedAt, resumeId, auth.user.id);
        return jsonNoStore({ resume: resumeToStore }, 200);
      }
      return jsonNoStore({ error: "resumeConflict" }, 409);
    }
    throw error;
  }
}

export function handleDeleteResume(request: Request, resumeId: string): Response {
  const auth = authenticateRequest(request);
  if (!auth) return unauthorized();
  const blocked = enforceRateLimit(request, getRateLimitPolicies().resumeWrite, auth.user.id);
  if (blocked) return blocked;

  if (!isValidResumeId(resumeId)) {
    return jsonNoStore({ error: "notFound" }, 404);
  }

  const db = getDb();
  const result = db
    .prepare("DELETE FROM resumes WHERE id = ? AND user_id = ?")
    .run(resumeId, auth.user.id);

  if (Number(result.changes) === 0) {
    return jsonNoStore({ error: "notFound" }, 404);
  }

  return jsonNoStore({ ok: true, id: resumeId }, 200);
}
