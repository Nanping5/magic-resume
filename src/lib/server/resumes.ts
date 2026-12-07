import { randomUUID } from "node:crypto";
import type { ResumeData } from "@/types/resume";
import { ResumeImportError } from "../resume-import-schema";
import { readLimitedJson } from "./ai-request";
import { getDb } from "./db";
import { authenticateRequest } from "./auth";
import { enforceRateLimit, getRateLimitPolicies } from "./rate-limit";

const MAX_RESUME_PAYLOAD_BYTES = 10 * 1024 * 1024; // 10 MB per resume document
const DEFAULT_MAX_RESUMES_PER_USER = 100;
const RESUME_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

function getMaxResumesPerUser(): number {
  const raw = process.env.MAX_RESUMES_PER_USER?.trim();
  if (!raw) return DEFAULT_MAX_RESUMES_PER_USER;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_MAX_RESUMES_PER_USER;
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

  const payload = parsed.data;
  const now = new Date().toISOString();
  const id = isValidResumeId(payload.id) ? payload.id : randomUUID();
  const db = getDb();

  // Check if this ID is already owned by someone (prevent cross-user overwrite)
  const existing = db
    .prepare("SELECT user_id FROM resumes WHERE id = ?")
    .get(id) as { user_id: string } | undefined;

  if (existing) {
    if (existing.user_id !== auth.user.id) {
      return jsonNoStore({ error: "forbidden" }, 403);
    }
    return jsonNoStore({ error: "resumeAlreadyExists" }, 409);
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
  const createdAt =
    typeof payload.createdAt === "string" && payload.createdAt ? payload.createdAt : now;
  const updatedAt =
    typeof payload.updatedAt === "string" && payload.updatedAt ? payload.updatedAt : now;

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

  try {
    db.prepare(
      `INSERT INTO resumes (id, user_id, title, template_id, data_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, auth.user.id, title, templateId, dataJson, createdAt, updatedAt);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return jsonNoStore({ error: "resumeAlreadyExists" }, 409);
    }
    throw error;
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

  const db = getDb();
  const existing = db
    .prepare("SELECT id, user_id, created_at FROM resumes WHERE id = ?")
    .get(resumeId) as { id: string; user_id: string; created_at: string } | undefined;

  if (existing && existing.user_id !== auth.user.id) {
    // Never reveal or allow modifying another user's resume
    return jsonNoStore({ error: "notFound" }, 404);
  }

  const payload = parsed.data;
  const now = new Date().toISOString();
  const title =
    typeof payload.title === "string" && payload.title.trim()
      ? payload.title.trim()
      : "未命名简历";
  const templateId =
    typeof payload.templateId === "string" ? payload.templateId : null;
  const createdAt =
    existing?.created_at ||
    (typeof payload.createdAt === "string" && payload.createdAt ? payload.createdAt : now);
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

  if (existing) {
    db.prepare(
      `UPDATE resumes
       SET title = ?, template_id = ?, data_json = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(title, templateId, dataJson, updatedAt, resumeId, auth.user.id);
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
