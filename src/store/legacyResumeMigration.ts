import type { ResumeData } from "@/types/resume";
import {
  RESUME_DOC_PREFIX,
  RESUME_INDEX_KEY,
  RESUME_STORAGE_KEY,
} from "./resumePersistence";

export const LEGACY_MIGRATION_DISMISSED_PREFIX =
  "nam-resume-legacy-migration-dismissed:";

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem"> &
  Partial<Pick<Storage, "key" | "length">>;

function getDefaultStorage(): StorageLike | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function isLegacyResumeCandidate(value: unknown): value is ResumeData {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.id !== "string" || !candidate.id.trim()) return false;
  const hasBasic =
    Boolean(candidate.basic) &&
    typeof candidate.basic === "object" &&
    !Array.isArray(candidate.basic);
  const hasTitle = typeof candidate.title === "string";
  return hasBasic || hasTitle;
}

function toTimestamp(value: unknown): number {
  if (typeof value !== "string") return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function readLegacyLocalResumes(
  storage: Pick<Storage, "getItem"> & Partial<Pick<Storage, "key" | "length">> | undefined = getDefaultStorage()
): ResumeData[] {
  if (!storage) return [];

  const merged = new Map<string, ResumeData>();
  const upsert = (resume: unknown, preferIfEqual = false) => {
    if (!isLegacyResumeCandidate(resume)) return;
    const existing = merged.get(resume.id);
    if (!existing) {
      merged.set(resume.id, resume);
      return;
    }
    const nextTs = toTimestamp(resume.updatedAt || resume.createdAt);
    const prevTs = toTimestamp(existing.updatedAt || existing.createdAt);
    if (nextTs > prevTs || (preferIfEqual && nextTs === prevTs)) {
      merged.set(resume.id, resume);
    }
  };

  // 1. Old monolithic Zustand persist storage (`resume-storage`)
  try {
    const rawMonolith = storage.getItem(RESUME_STORAGE_KEY);
    if (rawMonolith) {
      const parsed = JSON.parse(rawMonolith) as {
        state?: { resumes?: Record<string, unknown> };
      };
      const resumes = parsed?.state?.resumes;
      if (resumes && typeof resumes === "object" && !Array.isArray(resumes)) {
        for (const item of Object.values(resumes)) {
          upsert(item, false);
        }
      }
    }
  } catch {
    // Ignore malformed legacy monolith entry
  }

  // 2. Indexed per-document storage (`magic-resume-index` + `magic-resume-doc:<id>`)
  const seenDocKeys = new Set<string>();
  try {
    const rawIndex = storage.getItem(RESUME_INDEX_KEY);
    if (rawIndex) {
      const parsed = JSON.parse(rawIndex) as { ids?: unknown };
      if (Array.isArray(parsed?.ids)) {
        for (const id of parsed.ids) {
          if (typeof id !== "string" || !id.trim()) continue;
          const docKey = `${RESUME_DOC_PREFIX}${id}`;
          seenDocKeys.add(docKey);
          try {
            const rawDoc = storage.getItem(docKey);
            if (rawDoc) upsert(JSON.parse(rawDoc), true);
          } catch {
            // Skip corrupted doc
          }
        }
      }
    }
  } catch {
    // Ignore malformed index
  }

  // 3. Any orphaned `magic-resume-doc:*` entries not listed in the index
  if (typeof storage.length === "number" && typeof storage.key === "function") {
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key || !key.startsWith(RESUME_DOC_PREFIX) || seenDocKeys.has(key)) {
        continue;
      }
      try {
        const rawDoc = storage.getItem(key);
        if (rawDoc) upsert(JSON.parse(rawDoc), true);
      } catch {
        // Skip corrupted doc
      }
    }
  }

  return Array.from(merged.values()).sort(
    (a, b) =>
      toTimestamp(b.updatedAt || b.createdAt) -
      toTimestamp(a.updatedAt || a.createdAt)
  );
}

export function clearLegacyLocalResumes(
  storage: StorageLike | undefined = getDefaultStorage()
): void {
  if (!storage) return;
  const docKeys = new Set<string>();

  try {
    const rawIndex = storage.getItem(RESUME_INDEX_KEY);
    if (rawIndex) {
      const parsed = JSON.parse(rawIndex) as { ids?: unknown };
      if (Array.isArray(parsed?.ids)) {
        for (const id of parsed.ids) {
          if (typeof id === "string" && id.trim()) {
            docKeys.add(`${RESUME_DOC_PREFIX}${id}`);
          }
        }
      }
    }
  } catch {
    // Ignore malformed index
  }

  if (typeof storage.length === "number" && typeof storage.key === "function") {
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && key.startsWith(RESUME_DOC_PREFIX)) {
        docKeys.add(key);
      }
    }
  }

  try {
    storage.removeItem(RESUME_STORAGE_KEY);
  } catch {}
  try {
    storage.removeItem(RESUME_INDEX_KEY);
  } catch {}
  for (const key of Array.from(docKeys)) {
    try {
      storage.removeItem(key);
    } catch {}
  }
}

export function isLegacyMigrationDismissed(
  userId: string,
  storage: Pick<Storage, "getItem"> | undefined = getDefaultStorage()
): boolean {
  if (!storage || !userId) return false;
  try {
    return storage.getItem(`${LEGACY_MIGRATION_DISMISSED_PREFIX}${userId}`) === "1";
  } catch {
    return false;
  }
}

export function dismissLegacyMigration(
  userId: string,
  storage: Pick<Storage, "setItem"> | undefined = getDefaultStorage()
): void {
  if (!storage || !userId) return;
  try {
    storage.setItem(`${LEGACY_MIGRATION_DISMISSED_PREFIX}${userId}`, "1");
  } catch {}
}

export interface LegacyMigrationResult {
  imported: ResumeData[];
  skipped: number;
  failed: Array<{ id: string; error: string }>;
}

export async function migrateLegacyResumesToCloud({
  resumes,
  existingCloudIds,
  uploadResume,
  onClearLegacy,
}: {
  resumes: ResumeData[];
  existingCloudIds: Set<string>;
  uploadResume: (
    resume: ResumeData
  ) => Promise<{ ok: true; resume: ResumeData } | { ok: false; error: string }>;
  onClearLegacy?: () => void;
}): Promise<LegacyMigrationResult> {
  const imported: ResumeData[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  let skipped = 0;

  for (const resume of resumes) {
    if (existingCloudIds.has(resume.id)) {
      skipped += 1;
      continue;
    }
    try {
      const result = await uploadResume(resume);
      if (result.ok) {
        imported.push(result.resume);
      } else {
        failed.push({ id: resume.id, error: result.error });
      }
    } catch (error) {
      failed.push({
        id: resume.id,
        error: error instanceof Error ? error.message : "unknown",
      });
    }
  }

  if (failed.length === 0) {
    onClearLegacy?.();
  }

  return { imported, skipped, failed };
}
