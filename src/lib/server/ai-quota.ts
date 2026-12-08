import type { AIProtocol } from "../../config/ai-models";
import { ResumeImportError } from "../resume-import-schema";
import type { AIGenerationInput } from "./ai-provider";
import { getDb } from "./db";

export const DEFAULT_USER_DAILY_INPUT_TOKENS = 2_000_000;
export const DEFAULT_GLOBAL_DAILY_INPUT_TOKENS = 50_000_000;

export interface InputTokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  totalInputTokens: number;
}

export interface QuotaStatus {
  dateUtc: string;
  userUsed: number;
  userLimit: number;
  userRemaining: number;
  globalUsed: number;
  globalLimit: number;
}

export interface OfficialAIUsageRecordOptions {
  nowMs?: number;
  dateUtc?: string;
  reservedInputTokens?: number;
}

function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getOfficialAIUserDailyTokenLimit(): number {
  return readPositiveIntEnv(
    "OFFICIAL_AI_USER_DAILY_INPUT_TOKENS",
    DEFAULT_USER_DAILY_INPUT_TOKENS
  );
}

export function getOfficialAIGlobalDailyTokenLimit(): number {
  return readPositiveIntEnv(
    "OFFICIAL_AI_GLOBAL_DAILY_INPUT_TOKENS",
    DEFAULT_GLOBAL_DAILY_INPUT_TOKENS
  );
}

export function getUtcDateKey(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * Conservative token estimator for pre-flight quota checks and streaming
 * responses when the upstream does not emit usage metadata.
 */
export function estimateInputTokens(input: Pick<AIGenerationInput, "system" | "text" | "images" | "pdfFile">): number {
  const textChars = (input.system?.length ?? 0) + (input.text?.length ?? 0);
  // CJK text averages ~1.5-2 chars/token; dividing by 2 is a safe conservative bound.
  let tokens = Math.max(1, Math.ceil(textChars / 2));

  if (input.images?.length) {
    tokens += input.images.length * 1600;
  }

  if (input.pdfFile?.data) {
    const approxBytes = Math.floor((input.pdfFile.data.length * 3) / 4);
    tokens += 2000 + Math.ceil(approxBytes / 200);
  }

  return tokens;
}

function toSafeInt(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Extracts total input tokens (INCLUDING cached input tokens) from upstream
 * API responses across OpenAI Chat Completions, OpenAI Responses, Gemini, and Anthropic.
 */
export function extractInputTokenUsage(
  protocol: AIProtocol,
  payload: unknown,
  fallbackEstimate: number
): InputTokenUsage {
  const data =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};

  if (protocol === "gemini") {
    const meta = (data.usageMetadata ?? {}) as Record<string, unknown>;
    const promptTokens = toSafeInt(meta.promptTokenCount);
    const cachedTokens = toSafeInt(meta.cachedContentTokenCount);
    if (promptTokens > 0 || cachedTokens > 0) {
      // Gemini promptTokenCount includes cachedContentTokenCount when present
      const total = Math.max(promptTokens, cachedTokens);
      return {
        inputTokens: Math.max(0, total - cachedTokens),
        cachedInputTokens: cachedTokens,
        totalInputTokens: total,
      };
    }
  } else if (protocol === "anthropic") {
    const usage = (data.usage ?? {}) as Record<string, unknown>;
    const uncached = toSafeInt(usage.input_tokens);
    const cacheRead = toSafeInt(usage.cache_read_input_tokens);
    const cacheCreate = toSafeInt(usage.cache_creation_input_tokens);
    const cached = cacheRead + cacheCreate;
    const total = uncached + cached;
    if (total > 0) {
      return {
        inputTokens: uncached,
        cachedInputTokens: cached,
        totalInputTokens: total,
      };
    }
  } else if (protocol === "responses") {
    const usage = (data.usage ?? {}) as Record<string, unknown>;
    const inputTotal = toSafeInt(usage.input_tokens);
    const details = (usage.input_tokens_details ?? {}) as Record<string, unknown>;
    const cached = toSafeInt(details.cached_tokens);
    if (inputTotal > 0 || cached > 0) {
      const total = Math.max(inputTotal, cached);
      return {
        inputTokens: Math.max(0, total - cached),
        cachedInputTokens: cached,
        totalInputTokens: total,
      };
    }
  } else {
    const usage = (data.usage ?? {}) as Record<string, unknown>;
    const promptTotal = toSafeInt(usage.prompt_tokens) || toSafeInt(usage.input_tokens);
    const details = (usage.prompt_tokens_details ?? usage.input_tokens_details ?? {}) as Record<string, unknown>;
    const cached =
      toSafeInt(details.cached_tokens) || toSafeInt(usage.prompt_cache_hit_tokens);
    if (promptTotal > 0 || cached > 0) {
      const total = Math.max(promptTotal, cached);
      return {
        inputTokens: Math.max(0, total - cached),
        cachedInputTokens: cached,
        totalInputTokens: total,
      };
    }
  }

  const est = Math.max(1, Math.floor(fallbackEstimate));
  return {
    inputTokens: est,
    cachedInputTokens: 0,
    totalInputTokens: est,
  };
}

export function getOfficialAIQuotaStatus(
  userId: string,
  options?: { nowMs?: number }
): QuotaStatus {
  const db = getDb();
  const dateUtc = getUtcDateKey(options?.nowMs);
  const userLimit = getOfficialAIUserDailyTokenLimit();
  const globalLimit = getOfficialAIGlobalDailyTokenLimit();

  const userRow = db
    .prepare(
      "SELECT total_input_tokens FROM ai_usage_daily WHERE user_id = ? AND date_utc = ?"
    )
    .get(userId, dateUtc) as { total_input_tokens: number } | undefined;

  const globalRow = db
    .prepare(
      "SELECT COALESCE(SUM(total_input_tokens), 0) AS total FROM ai_usage_daily WHERE date_utc = ?"
    )
    .get(dateUtc) as { total: number } | undefined;

  const userUsed = Number(userRow?.total_input_tokens ?? 0);
  const globalUsed = Number(globalRow?.total ?? 0);

  return {
    dateUtc,
    userUsed,
    userLimit,
    userRemaining: Math.max(0, userLimit - userUsed),
    globalUsed,
    globalLimit,
  };
}

/**
 * Enforces both per-user daily input token cap (default 2,000,000 including cache)
 * and the global daily safety cap before forwarding a request to Official Free AI.
 */
export function assertOfficialAIQuota(
  userId: string,
  estimatedInputTokens: number,
  options?: { nowMs?: number }
): QuotaStatus {
  const db = getDb();
  const now = options?.nowMs ?? Date.now();
  const dateUtc = getUtcDateKey(now);
  const userLimit = getOfficialAIUserDailyTokenLimit();
  const globalLimit = getOfficialAIGlobalDailyTokenLimit();
  const incoming = Math.max(1, Math.floor(estimatedInputTokens));
  const updatedAt = new Date(now).toISOString();

  // Reserve the estimated input budget atomically before contacting the
  // upstream. A check followed by a later write lets concurrent requests all
  // observe the same remaining quota and overshoot both user/global caps.
  db.exec("BEGIN IMMEDIATE");
  try {
    const userRow = db
      .prepare(
        "SELECT total_input_tokens FROM ai_usage_daily WHERE user_id = ? AND date_utc = ?"
      )
      .get(userId, dateUtc) as { total_input_tokens: number } | undefined;
    const globalRow = db
      .prepare(
        "SELECT COALESCE(SUM(total_input_tokens), 0) AS total FROM ai_usage_daily WHERE date_utc = ?"
      )
      .get(dateUtc) as { total: number } | undefined;

    const userUsed = Number(userRow?.total_input_tokens ?? 0);
    const globalUsed = Number(globalRow?.total ?? 0);
    if (userUsed + incoming > userLimit) {
      throw new ResumeImportError("quotaExceeded", 429);
    }
    if (globalUsed + incoming > globalLimit) {
      throw new ResumeImportError("globalQuotaExceeded", 429);
    }

    db.prepare(
      `INSERT INTO ai_usage_daily (
        user_id, date_utc, input_tokens, cached_input_tokens, total_input_tokens, request_count, updated_at
      ) VALUES (?, ?, ?, 0, ?, 0, ?)
      ON CONFLICT(user_id, date_utc) DO UPDATE SET
        input_tokens = ai_usage_daily.input_tokens + excluded.input_tokens,
        total_input_tokens = ai_usage_daily.total_input_tokens + excluded.total_input_tokens,
        updated_at = excluded.updated_at`
    ).run(userId, dateUtc, incoming, incoming, updatedAt);
    db.exec("COMMIT");

    return {
      dateUtc,
      userUsed: userUsed + incoming,
      userLimit,
      userRemaining: Math.max(0, userLimit - userUsed - incoming),
      globalUsed: globalUsed + incoming,
      globalLimit,
    };
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Preserve the original quota/database error.
    }
    throw error;
  }
}

export function recordOfficialAIUsage(
  userId: string,
  usage: InputTokenUsage,
  options?: OfficialAIUsageRecordOptions
): void {
  const db = getDb();
  const now = options?.nowMs ?? Date.now();
  const dateUtc = options?.dateUtc ?? getUtcDateKey(now);
  const updatedAt = new Date(now).toISOString();
  const reservedInputTokens = Math.max(
    0,
    Math.floor(options?.reservedInputTokens ?? 0)
  );
  const inputTokens = Math.max(0, Math.floor(usage.inputTokens));
  const cachedInputTokens = Math.max(0, Math.floor(usage.cachedInputTokens));
  const totalInputTokens = Math.max(0, Math.floor(usage.totalInputTokens));

  // `assertOfficialAIQuota` stores a conservative estimate in `input_tokens`
  // and `total_input_tokens`. Replace that reservation with the real usage
  // instead of charging both values.
  db.prepare(
    `INSERT INTO ai_usage_daily (
      user_id, date_utc, input_tokens, cached_input_tokens, total_input_tokens, request_count, updated_at
    ) VALUES (?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(user_id, date_utc) DO UPDATE SET
      input_tokens = ai_usage_daily.input_tokens + excluded.input_tokens - ?,
      cached_input_tokens = ai_usage_daily.cached_input_tokens + excluded.cached_input_tokens,
      total_input_tokens = ai_usage_daily.total_input_tokens + excluded.total_input_tokens - ?,
      request_count = ai_usage_daily.request_count + 1,
      updated_at = excluded.updated_at`
  ).run(
    userId,
    dateUtc,
    inputTokens,
    cachedInputTokens,
    totalInputTokens,
    updatedAt,
    reservedInputTokens,
    reservedInputTokens,
  );
}

/**
 * Releases a previously reserved input token budget when an upstream call fails
 * before completing, so transient outages or aborted requests never consume a
 * user's daily quota.
 */
export function releaseOfficialAIQuotaReservation(
  userId: string,
  reservedInputTokens: number,
  dateUtc?: string
): void {
  const tokens = Math.max(0, Math.floor(reservedInputTokens));
  if (tokens <= 0) return;
  const db = getDb();
  const targetDate = dateUtc ?? getUtcDateKey();
  const updatedAt = new Date().toISOString();
  db.prepare(
    `UPDATE ai_usage_daily
     SET input_tokens = MAX(0, input_tokens - ?),
         total_input_tokens = MAX(0, total_input_tokens - ?),
         updated_at = ?
     WHERE user_id = ? AND date_utc = ?`
  ).run(tokens, tokens, updatedAt, userId, targetDate);
}
