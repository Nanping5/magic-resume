import type { AIProtocol } from "../../config/ai-models";
import { ResumeImportError } from "../resume-import-schema";
import type { AIGenerationInput } from "./ai-provider";
import { getDb } from "./db";

export const DEFAULT_USER_DAILY_INPUT_TOKENS = 2_000_000;
export const DEFAULT_GLOBAL_DAILY_INPUT_TOKENS = 50_000_000;
export const DEFAULT_USER_DAILY_OUTPUT_TOKENS = 400_000;
export const DEFAULT_GLOBAL_DAILY_OUTPUT_TOKENS = 10_000_000;
export const DEFAULT_USER_DAILY_REQUESTS = 200;
export const DEFAULT_GLOBAL_DAILY_REQUESTS = 5_000;
export const DEFAULT_MINERU_USER_DAILY_FILES = 20;
export const DEFAULT_MINERU_GLOBAL_DAILY_FILES = 500;

export interface InputTokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  totalInputTokens: number;
  outputTokens?: number;
}

export interface QuotaStatus {
  dateUtc: string;
  userUsed: number;
  userLimit: number;
  userRemaining: number;
  userOutputUsed: number;
  userOutputLimit: number;
  userRequestsUsed: number;
  userRequestsLimit: number;
  globalUsed: number;
  globalLimit: number;
}

export interface OfficialAIUsageRecordOptions {
  nowMs?: number;
  dateUtc?: string;
  reservedInputTokens?: number;
  reservedOutputTokens?: number;
  reservedRequest?: boolean;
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

export function getOfficialAIUserDailyOutputTokenLimit(): number {
  return readPositiveIntEnv(
    "OFFICIAL_AI_USER_DAILY_OUTPUT_TOKENS",
    DEFAULT_USER_DAILY_OUTPUT_TOKENS
  );
}

export function getOfficialAIGlobalDailyOutputTokenLimit(): number {
  return readPositiveIntEnv(
    "OFFICIAL_AI_GLOBAL_DAILY_OUTPUT_TOKENS",
    DEFAULT_GLOBAL_DAILY_OUTPUT_TOKENS
  );
}

export function getOfficialAIUserDailyRequestLimit(): number {
  return readPositiveIntEnv(
    "OFFICIAL_AI_USER_DAILY_REQUESTS",
    DEFAULT_USER_DAILY_REQUESTS
  );
}

export function getOfficialAIGlobalDailyRequestLimit(): number {
  return readPositiveIntEnv(
    "OFFICIAL_AI_GLOBAL_DAILY_REQUESTS",
    DEFAULT_GLOBAL_DAILY_REQUESTS
  );
}

export function getMinerUUserDailyFileLimit(): number {
  return readPositiveIntEnv(
    "MINERU_USER_DAILY_FILES",
    DEFAULT_MINERU_USER_DAILY_FILES
  );
}

export function getMinerUGlobalDailyFileLimit(): number {
  return readPositiveIntEnv(
    "MINERU_GLOBAL_DAILY_FILES",
    DEFAULT_MINERU_GLOBAL_DAILY_FILES
  );
}

export function getUtcDateKey(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * Conservative token estimator for pre-flight quota checks and streaming
 * responses when the upstream does not emit usage metadata.
 */
export function estimateInputTokens(
  input: Pick<AIGenerationInput, "system" | "text" | "images" | "pdfFile">
): number {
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

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Extracts explicit token usage fields present in a response or stream chunk
 * WITHOUT falling back to estimates. Returns null fields when absent so
 * streaming parsers can merge `message_start` and `message_delta` accurately.
 */
export function extractRawTokenUsage(
  protocol: AIProtocol,
  payload: unknown
): {
  inputTokens?: number;
  cachedInputTokens?: number;
  totalInputTokens?: number;
  outputTokens?: number;
} {
  const data = asObj(payload);

  if (protocol === "gemini") {
    const meta = asObj(data.usageMetadata);
    const promptTokens = toSafeInt(meta.promptTokenCount);
    const cachedTokens = toSafeInt(meta.cachedContentTokenCount);
    const outputTokens = toSafeInt(meta.candidatesTokenCount);
    const result: {
      inputTokens?: number;
      cachedInputTokens?: number;
      totalInputTokens?: number;
      outputTokens?: number;
    } = {};
    if (promptTokens > 0 || cachedTokens > 0) {
      const total = Math.max(promptTokens, cachedTokens);
      result.inputTokens = Math.max(0, total - cachedTokens);
      result.cachedInputTokens = cachedTokens;
      result.totalInputTokens = total;
    }
    if (outputTokens > 0) {
      result.outputTokens = outputTokens;
    }
    return result;
  }

  if (protocol === "anthropic") {
    // Anthropic emits input/cache usage under `message.usage` in `message_start`,
    // and cumulative `output_tokens` under `usage` in `message_delta` (and non-streaming root `usage`).
    const msgUsage = asObj(asObj(data.message).usage);
    const rootUsage = asObj(data.usage);
    const inputSource =
      toSafeInt(msgUsage.input_tokens) > 0 ||
      toSafeInt(msgUsage.cache_read_input_tokens) > 0 ||
      toSafeInt(msgUsage.cache_creation_input_tokens) > 0
        ? msgUsage
        : rootUsage;

    const uncached = toSafeInt(inputSource.input_tokens);
    const cacheRead = toSafeInt(inputSource.cache_read_input_tokens);
    const cacheCreate = toSafeInt(inputSource.cache_creation_input_tokens);
    const cached = cacheRead + cacheCreate;
    const total = uncached + cached;
    const outputTokens = Math.max(
      toSafeInt(rootUsage.output_tokens),
      toSafeInt(msgUsage.output_tokens)
    );

    const result: {
      inputTokens?: number;
      cachedInputTokens?: number;
      totalInputTokens?: number;
      outputTokens?: number;
    } = {};
    if (total > 0) {
      result.inputTokens = uncached;
      result.cachedInputTokens = cached;
      result.totalInputTokens = total;
    }
    if (outputTokens > 0) {
      result.outputTokens = outputTokens;
    }
    return result;
  }

  if (protocol === "responses") {
    const resp = asObj(data.response);
    const usage = Object.keys(asObj(resp.usage)).length
      ? asObj(resp.usage)
      : asObj(data.usage);
    const inputTotal = toSafeInt(usage.input_tokens);
    const details = asObj(usage.input_tokens_details);
    const cached = toSafeInt(details.cached_tokens);
    const outputTokens = toSafeInt(usage.output_tokens);
    const result: {
      inputTokens?: number;
      cachedInputTokens?: number;
      totalInputTokens?: number;
      outputTokens?: number;
    } = {};
    if (inputTotal > 0 || cached > 0) {
      const total = Math.max(inputTotal, cached);
      result.inputTokens = Math.max(0, total - cached);
      result.cachedInputTokens = cached;
      result.totalInputTokens = total;
    }
    if (outputTokens > 0) {
      result.outputTokens = outputTokens;
    }
    return result;
  }

  // chat-completions (OpenAI / DeepSeek / Qwen / Doubao)
  const usage = asObj(data.usage);
  const promptTotal = toSafeInt(usage.prompt_tokens) || toSafeInt(usage.input_tokens);
  const details = asObj(usage.prompt_tokens_details ?? usage.input_tokens_details);
  const cached =
    toSafeInt(details.cached_tokens) || toSafeInt(usage.prompt_cache_hit_tokens);
  const outputTokens =
    toSafeInt(usage.completion_tokens) || toSafeInt(usage.output_tokens);
  const result: {
    inputTokens?: number;
    cachedInputTokens?: number;
    totalInputTokens?: number;
    outputTokens?: number;
  } = {};
  if (promptTotal > 0 || cached > 0) {
    const total = Math.max(promptTotal, cached);
    result.inputTokens = Math.max(0, total - cached);
    result.cachedInputTokens = cached;
    result.totalInputTokens = total;
  }
  if (outputTokens > 0) {
    result.outputTokens = outputTokens;
  }
  return result;
}

/**
 * Extracts total input tokens (INCLUDING cached input tokens) and output tokens
 * from upstream API responses across OpenAI, Gemini, and Anthropic.
 */
export function extractInputTokenUsage(
  protocol: AIProtocol,
  payload: unknown,
  fallbackEstimate: number,
  fallbackOutputEstimate = 0
): InputTokenUsage {
  const raw = extractRawTokenUsage(protocol, payload);
  const est = Math.max(1, Math.floor(fallbackEstimate));
  const outEst = Math.max(0, Math.floor(fallbackOutputEstimate));
  return {
    inputTokens: raw.totalInputTokens ? (raw.inputTokens ?? 0) : est,
    cachedInputTokens: raw.totalInputTokens ? (raw.cachedInputTokens ?? 0) : 0,
    totalInputTokens: raw.totalInputTokens ?? est,
    outputTokens: raw.outputTokens ?? outEst,
  };
}

export function getOfficialAIQuotaStatus(
  userId: string,
  options?: { nowMs?: number }
): QuotaStatus {
  const db = getDb();
  const dateUtc = getUtcDateKey(options?.nowMs);
  const userLimit = getOfficialAIUserDailyTokenLimit();
  const userOutputLimit = getOfficialAIUserDailyOutputTokenLimit();
  const userRequestsLimit = getOfficialAIUserDailyRequestLimit();
  const globalLimit = getOfficialAIGlobalDailyTokenLimit();

  const userRow = db
    .prepare(
      "SELECT total_input_tokens, output_tokens, request_count FROM ai_usage_daily WHERE user_id = ? AND date_utc = ?"
    )
    .get(userId, dateUtc) as
    | { total_input_tokens: number; output_tokens: number; request_count: number }
    | undefined;

  const globalRow = db
    .prepare(
      "SELECT COALESCE(SUM(total_input_tokens), 0) AS total FROM ai_usage_daily WHERE date_utc = ?"
    )
    .get(dateUtc) as { total: number } | undefined;

  const userUsed = Number(userRow?.total_input_tokens ?? 0);
  const userOutputUsed = Number(userRow?.output_tokens ?? 0);
  const userRequestsUsed = Number(userRow?.request_count ?? 0);
  const globalUsed = Number(globalRow?.total ?? 0);

  return {
    dateUtc,
    userUsed,
    userLimit,
    userRemaining: Math.max(0, userLimit - userUsed),
    userOutputUsed,
    userOutputLimit,
    userRequestsUsed,
    userRequestsLimit,
    globalUsed,
    globalLimit,
  };
}

/**
 * Non-reserving pre-flight check used before expensive pre-processing (e.g. MinerU)
 * so users who have already exhausted Official AI quota cannot burn shared MinerU quota.
 */
export function checkOfficialAIQuotaAvailable(
  userId: string,
  minInputTokens = 1,
  options?: { nowMs?: number }
): void {
  const db = getDb();
  const dateUtc = getUtcDateKey(options?.nowMs);
  const userInputLimit = getOfficialAIUserDailyTokenLimit();
  const globalInputLimit = getOfficialAIGlobalDailyTokenLimit();
  const userOutputLimit = getOfficialAIUserDailyOutputTokenLimit();
  const globalOutputLimit = getOfficialAIGlobalDailyOutputTokenLimit();
  const userReqLimit = getOfficialAIUserDailyRequestLimit();
  const globalReqLimit = getOfficialAIGlobalDailyRequestLimit();
  const incoming = Math.max(1, Math.floor(minInputTokens));

  const userRow = db
    .prepare(
      "SELECT total_input_tokens, output_tokens, request_count FROM ai_usage_daily WHERE user_id = ? AND date_utc = ?"
    )
    .get(userId, dateUtc) as
    | { total_input_tokens: number; output_tokens: number; request_count: number }
    | undefined;
  const globalRow = db
    .prepare(
      `SELECT COALESCE(SUM(total_input_tokens), 0) AS total_input,
              COALESCE(SUM(output_tokens), 0) AS total_output,
              COALESCE(SUM(request_count), 0) AS total_requests
       FROM ai_usage_daily WHERE date_utc = ?`
    )
    .get(dateUtc) as
    | { total_input: number; total_output: number; total_requests: number }
    | undefined;

  const userInput = Number(userRow?.total_input_tokens ?? 0);
  const userOutput = Number(userRow?.output_tokens ?? 0);
  const userReqs = Number(userRow?.request_count ?? 0);
  const globalInput = Number(globalRow?.total_input ?? 0);
  const globalOutput = Number(globalRow?.total_output ?? 0);
  const globalReqs = Number(globalRow?.total_requests ?? 0);

  if (
    userInput + incoming > userInputLimit ||
    userOutput >= userOutputLimit ||
    userReqs + 1 > userReqLimit
  ) {
    throw new ResumeImportError("quotaExceeded", 429);
  }
  if (
    globalInput + incoming > globalInputLimit ||
    globalOutput >= globalOutputLimit ||
    globalReqs + 1 > globalReqLimit
  ) {
    throw new ResumeImportError("globalQuotaExceeded", 429);
  }
}

/**
 * Atomically enforces and reserves per-user and global daily input tokens,
 * output tokens, and request counts before contacting Official Free AI.
 */
export function assertOfficialAIQuota(
  userId: string,
  estimatedInputTokens: number,
  options?: { nowMs?: number; estimatedOutputTokens?: number }
): QuotaStatus {
  const db = getDb();
  const now = options?.nowMs ?? Date.now();
  const dateUtc = getUtcDateKey(now);
  const userLimit = getOfficialAIUserDailyTokenLimit();
  const globalLimit = getOfficialAIGlobalDailyTokenLimit();
  const userOutputLimit = getOfficialAIUserDailyOutputTokenLimit();
  const globalOutputLimit = getOfficialAIGlobalDailyOutputTokenLimit();
  const userRequestsLimit = getOfficialAIUserDailyRequestLimit();
  const globalRequestsLimit = getOfficialAIGlobalDailyRequestLimit();

  const incomingInput = Math.max(1, Math.floor(estimatedInputTokens));
  const incomingOutput = Math.max(0, Math.floor(options?.estimatedOutputTokens ?? 0));
  const updatedAt = new Date(now).toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    const userRow = db
      .prepare(
        "SELECT total_input_tokens, output_tokens, request_count FROM ai_usage_daily WHERE user_id = ? AND date_utc = ?"
      )
      .get(userId, dateUtc) as
      | { total_input_tokens: number; output_tokens: number; request_count: number }
      | undefined;
    const globalRow = db
      .prepare(
        `SELECT COALESCE(SUM(total_input_tokens), 0) AS total_input,
                COALESCE(SUM(output_tokens), 0) AS total_output,
                COALESCE(SUM(request_count), 0) AS total_requests
         FROM ai_usage_daily WHERE date_utc = ?`
      )
      .get(dateUtc) as
      | { total_input: number; total_output: number; total_requests: number }
      | undefined;

    const userUsed = Number(userRow?.total_input_tokens ?? 0);
    const userOutputUsed = Number(userRow?.output_tokens ?? 0);
    const userRequestsUsed = Number(userRow?.request_count ?? 0);
    const globalUsed = Number(globalRow?.total_input ?? 0);
    const globalOutputUsed = Number(globalRow?.total_output ?? 0);
    const globalRequestsUsed = Number(globalRow?.total_requests ?? 0);

    if (
      userUsed + incomingInput > userLimit ||
      userOutputUsed + incomingOutput > userOutputLimit ||
      (incomingOutput === 0 && userOutputUsed >= userOutputLimit) ||
      userRequestsUsed + 1 > userRequestsLimit
    ) {
      throw new ResumeImportError("quotaExceeded", 429);
    }
    if (
      globalUsed + incomingInput > globalLimit ||
      globalOutputUsed + incomingOutput > globalOutputLimit ||
      (incomingOutput === 0 && globalOutputUsed >= globalOutputLimit) ||
      globalRequestsUsed + 1 > globalRequestsLimit
    ) {
      throw new ResumeImportError("globalQuotaExceeded", 429);
    }

    db.prepare(
      `INSERT INTO ai_usage_daily (
        user_id, date_utc, input_tokens, cached_input_tokens, total_input_tokens, output_tokens, request_count, updated_at
      ) VALUES (?, ?, ?, 0, ?, ?, 1, ?)
      ON CONFLICT(user_id, date_utc) DO UPDATE SET
        input_tokens = ai_usage_daily.input_tokens + excluded.input_tokens,
        total_input_tokens = ai_usage_daily.total_input_tokens + excluded.total_input_tokens,
        output_tokens = ai_usage_daily.output_tokens + excluded.output_tokens,
        request_count = ai_usage_daily.request_count + 1,
        updated_at = excluded.updated_at`
    ).run(userId, dateUtc, incomingInput, incomingInput, incomingOutput, updatedAt);
    db.exec("COMMIT");

    return {
      dateUtc,
      userUsed: userUsed + incomingInput,
      userLimit,
      userRemaining: Math.max(0, userLimit - userUsed - incomingInput),
      userOutputUsed: userOutputUsed + incomingOutput,
      userOutputLimit,
      userRequestsUsed: userRequestsUsed + 1,
      userRequestsLimit,
      globalUsed: globalUsed + incomingInput,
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
  const reservedOutputTokens = Math.max(
    0,
    Math.floor(options?.reservedOutputTokens ?? 0)
  );
  const reservedRequest =
    options?.reservedRequest ?? reservedInputTokens > 0;
  const inputTokens = Math.max(0, Math.floor(usage.inputTokens));
  const cachedInputTokens = Math.max(0, Math.floor(usage.cachedInputTokens));
  const totalInputTokens = Math.max(0, Math.floor(usage.totalInputTokens));
  const outputTokens = Math.max(0, Math.floor(usage.outputTokens ?? 0));
  const requestIncrement = reservedRequest ? 0 : 1;

  // Clamp subtractions at 0 so clock skew or mismatched estimates can never produce negative totals.
  db.prepare(
    `INSERT INTO ai_usage_daily (
      user_id, date_utc, input_tokens, cached_input_tokens, total_input_tokens, output_tokens, request_count, updated_at
    ) VALUES (?, ?, MAX(0, ? - ?), ?, MAX(0, ? - ?), MAX(0, ? - ?), 1, ?)
    ON CONFLICT(user_id, date_utc) DO UPDATE SET
      input_tokens = MAX(0, ai_usage_daily.input_tokens + ? - ?),
      cached_input_tokens = ai_usage_daily.cached_input_tokens + excluded.cached_input_tokens,
      total_input_tokens = MAX(0, ai_usage_daily.total_input_tokens + ? - ?),
      output_tokens = MAX(0, ai_usage_daily.output_tokens + ? - ?),
      request_count = ai_usage_daily.request_count + ?,
      updated_at = excluded.updated_at`
  ).run(
    userId,
    dateUtc,
    inputTokens,
    reservedInputTokens,
    cachedInputTokens,
    totalInputTokens,
    reservedInputTokens,
    outputTokens,
    reservedOutputTokens,
    updatedAt,
    inputTokens,
    reservedInputTokens,
    totalInputTokens,
    reservedInputTokens,
    outputTokens,
    reservedOutputTokens,
    requestIncrement
  );
}

/**
 * Releases a previously reserved Official AI budget (input tokens, output tokens,
 * and request count) when an upstream call fails before completing.
 */
export function releaseOfficialAIQuotaReservation(
  userId: string,
  reservedInputTokens: number,
  dateUtc?: string,
  options?: { reservedOutputTokens?: number; releaseRequest?: boolean }
): void {
  const tokens = Math.max(0, Math.floor(reservedInputTokens));
  const outputTokens = Math.max(0, Math.floor(options?.reservedOutputTokens ?? 0));
  const reqDecrement = options?.releaseRequest === false ? 0 : 1;
  if (tokens <= 0 && outputTokens <= 0 && reqDecrement <= 0) return;
  const db = getDb();
  const targetDate = dateUtc ?? getUtcDateKey();
  const updatedAt = new Date().toISOString();
  db.prepare(
    `UPDATE ai_usage_daily
     SET input_tokens = MAX(0, input_tokens - ?),
         total_input_tokens = MAX(0, total_input_tokens - ?),
         output_tokens = MAX(0, output_tokens - ?),
         request_count = MAX(0, request_count - ?),
         updated_at = ?
     WHERE user_id = ? AND date_utc = ?`
  ).run(tokens, tokens, outputTokens, reqDecrement, updatedAt, userId, targetDate);
}

/**
 * Atomically checks and reserves shared MinerU daily file quota (per-user & global).
 * Returns `{ allowed: true, dateUtc }` or `{ allowed: false, reason }`.
 */
export function reserveMinerUQuota(
  userId: string,
  fileCount: number,
  options?: { nowMs?: number }
): { allowed: true; dateUtc: string } | { allowed: false; reason: "user_quota" | "global_quota" } {
  const db = getDb();
  const now = options?.nowMs ?? Date.now();
  const dateUtc = getUtcDateKey(now);
  const incoming = Math.max(1, Math.floor(fileCount));
  const userLimit = getMinerUUserDailyFileLimit();
  const globalLimit = getMinerUGlobalDailyFileLimit();
  const updatedAt = new Date(now).toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    const userRow = db
      .prepare(
        "SELECT file_count FROM mineru_usage_daily WHERE user_id = ? AND date_utc = ?"
      )
      .get(userId, dateUtc) as { file_count: number } | undefined;
    const globalRow = db
      .prepare(
        "SELECT COALESCE(SUM(file_count), 0) AS total FROM mineru_usage_daily WHERE date_utc = ?"
      )
      .get(dateUtc) as { total: number } | undefined;

    const userUsed = Number(userRow?.file_count ?? 0);
    const globalUsed = Number(globalRow?.total ?? 0);
    if (userUsed + incoming > userLimit) {
      db.exec("ROLLBACK");
      return { allowed: false, reason: "user_quota" };
    }
    if (globalUsed + incoming > globalLimit) {
      db.exec("ROLLBACK");
      return { allowed: false, reason: "global_quota" };
    }

    db.prepare(
      `INSERT INTO mineru_usage_daily (
        user_id, date_utc, file_count, request_count, updated_at
      ) VALUES (?, ?, ?, 1, ?)
      ON CONFLICT(user_id, date_utc) DO UPDATE SET
        file_count = mineru_usage_daily.file_count + excluded.file_count,
        request_count = mineru_usage_daily.request_count + 1,
        updated_at = excluded.updated_at`
    ).run(userId, dateUtc, incoming, updatedAt);
    db.exec("COMMIT");
    return { allowed: true, dateUtc };
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback error
    }
    throw error;
  }
}

export function releaseMinerUQuotaReservation(
  userId: string,
  fileCount: number,
  dateUtc?: string
): void {
  const count = Math.max(0, Math.floor(fileCount));
  if (count <= 0) return;
  const db = getDb();
  const targetDate = dateUtc ?? getUtcDateKey();
  const updatedAt = new Date().toISOString();
  db.prepare(
    `UPDATE mineru_usage_daily
     SET file_count = MAX(0, file_count - ?),
         request_count = MAX(0, request_count - 1),
         updated_at = ?
     WHERE user_id = ? AND date_utc = ?`
  ).run(count, updatedAt, userId, targetDate);
}
