import { isValidBaseUrl } from "../../config/ai-models";
import { MAX_MARKDOWN_CHARACTERS } from "../../config/markdown-import";
import { combineAbortSignals } from "../abort-signal";
import { ResumeImportError } from "../resume-import-schema";
import { readBoundedResponseJson } from "./ai-request";
import {
  assertPublicEndpointUrl,
  fetchWithPinnedAddresses,
  type VerifiedAddress,
} from "./ssrf";
import {
  DEFAULT_MAX_ZIP_MARKDOWN_BYTES,
  extractMarkdownFromZip,
  ZipExtractError,
} from "./zip-extract";

export const DEFAULT_MINERU_BASE_URL = "https://mineru.net";
export const DEFAULT_MINERU_MODEL_VERSION = "vlm" as const;
export const DEFAULT_MINERU_LANGUAGE = "ch";
export const DEFAULT_MINERU_TIMEOUT_MS = 25_000;
export const DEFAULT_MINERU_POLL_INTERVAL_MS = 500;
export const MAX_MINERU_POLL_INTERVAL_MS = 1_000;
export const MAX_MINERU_BATCH_FILES = 50;
export const MAX_MINERU_FILE_BYTES = 200 * 1024 * 1024;
export const MAX_MINERU_ZIP_BYTES = 20 * 1024 * 1024;
export const MIN_MINERU_MARKDOWN_NON_WS_CHARS = 12;

export type MinerUModelVersion = "vlm" | "pipeline";

export interface MinerUConfig {
  enabled: boolean;
  apiKey: string;
  baseUrl: string;
  modelVersion: MinerUModelVersion;
  language: string;
  timeoutMs: number;
  pollIntervalMs: number;
  /** Whether BYOK (non-official) requests may use shared server MinerU quota. Defaults to false. */
  allowByok?: boolean;
}

export interface MinerUInputFile {
  name: string;
  data: Buffer;
  isOcr?: boolean;
}

export interface MinerUExtractionResult {
  markdown: string;
  batchId: string;
  modelVersion: MinerUModelVersion;
  fileCount: number;
  elapsedMs: number;
}

export type MinerUErrorReason =
  | "disabled"
  | "invalid_config"
  | "invalid_input"
  | "auth_failed"
  | "rate_limited"
  | "quota_exceeded"
  | "upload_failed"
  | "extract_failed"
  | "timeout"
  | "network_error"
  | "invalid_response"
  | "zip_error"
  | "empty_markdown";

export class MinerUError extends Error {
  constructor(
    public readonly reason: MinerUErrorReason,
    message: string,
    public readonly details?: {
      httpStatus?: number;
      apiCode?: string | number;
      traceId?: string;
    }
  ) {
    super(message);
    this.name = "MinerUError";
  }
}

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const ACTIVE_POLL_STATES = new Set([
  "waiting-file",
  "pending",
  "running",
  "converting",
  "processing",
]);

function readNonEmptyEnv(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseBoolEnv(raw?: string): boolean | undefined {
  if (raw === undefined) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return undefined;
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  return undefined;
}

function parseBoundedIntEnv(
  name: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = readNonEmptyEnv(name);
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

let warnedInvalidConfig = false;

export function resetMinerUWarningState(): void {
  warnedInvalidConfig = false;
}

export function loadMinerUConfig(): MinerUConfig {
  const rawEnabled = parseBoolEnv(process.env.MINERU_ENABLED) === true;
  const apiKey = readNonEmptyEnv("MINERU_API_KEY") ?? "";
  const baseUrl = (readNonEmptyEnv("MINERU_BASE_URL") ?? DEFAULT_MINERU_BASE_URL)
    .replace(/\/+$/, "");
  const rawModel = (
    readNonEmptyEnv("MINERU_MODEL_VERSION") ?? DEFAULT_MINERU_MODEL_VERSION
  ).toLowerCase();
  const modelVersion: MinerUModelVersion =
    rawModel === "pipeline" ? "pipeline" : "vlm";
  const language = readNonEmptyEnv("MINERU_LANGUAGE") ?? DEFAULT_MINERU_LANGUAGE;
  const timeoutMs = parseBoundedIntEnv(
    "MINERU_TIMEOUT_MS",
    DEFAULT_MINERU_TIMEOUT_MS,
    5_000,
    90_000
  );
  const pollIntervalMs = parseBoundedIntEnv(
    "MINERU_POLL_INTERVAL_MS",
    DEFAULT_MINERU_POLL_INTERVAL_MS,
    50,
    5_000
  );
  const allowByok = parseBoolEnv(process.env.MINERU_ALLOW_BYOK) === true;

  const valid =
    rawEnabled &&
    Boolean(apiKey) &&
    !/[\r\n]/.test(apiKey) &&
    isValidBaseUrl(baseUrl);

  if (rawEnabled && !valid && !warnedInvalidConfig) {
    warnedInvalidConfig = true;
    console.warn(
      "[mineru] MINERU_ENABLED=true but MINERU_API_KEY or MINERU_BASE_URL is missing/invalid. Keeping MinerU disabled and using fallback import."
    );
  }

  return {
    enabled: valid,
    apiKey,
    baseUrl,
    modelVersion,
    language,
    timeoutMs,
    pollIntervalMs,
    allowByok,
  };
}

export function isMinerUEnabled(): boolean {
  return loadMinerUConfig().enabled;
}

/** Strips query strings, credentials, and non-HTTP(S) payloads (e.g. data:) before logging. */
export function sanitizeUrlForLog(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "<redacted-url>";
    }
    return `${url.origin}${url.pathname}`;
  } catch {
    return "<invalid-url>";
  }
}

function sanitizeFilename(name: string, index: number): string {
  const extMatch = /\.(pdf|png|jpe?g|webp)$/i.exec(name.trim());
  const ext = extMatch ? extMatch[0].toLowerCase().replace(".jpeg", ".jpg") : ".pdf";
  return `resume-${index + 1}${ext}`;
}

export function sanitizeExtractedMarkdown(raw: string): string {
  // Strip unsafe control chars (keeping tab/newline/CR), empty-alt image placeholders
  // emitted by MinerU, and collapse excess blank lines.
  const cleaned = raw
    .replace(/^\uFEFF/, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/!\[\s*\]\((?:[^()\n]|\([^()\n]*\))+\)/g, "")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();

  if (cleaned.length <= MAX_MARKDOWN_CHARACTERS) {
    return cleaned;
  }
  return cleaned.slice(0, MAX_MARKDOWN_CHARACTERS).trim();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function classifyApiErrorCode(
  apiCode: string | number | undefined,
  msg: string
): MinerUErrorReason {
  const codeStr = String(apiCode ?? "");
  if (codeStr === "A0202" || codeStr === "A0211") return "auth_failed";
  if (codeStr === "-60018" || codeStr === "-60019") return "quota_exceeded";
  if (codeStr === "-60009" || /rate|limit|busy|queue/i.test(msg)) {
    return "rate_limited";
  }
  return "extract_failed";
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function isAbortOrTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  options: {
    fetcher: typeof fetch;
    signal: AbortSignal;
    deadlineMs: number;
    maxRetries?: number;
    stepLabel: string;
    allowPrivateResolve?: boolean;
  }
): Promise<Response> {
  const { fetcher, signal, deadlineMs, maxRetries = 1, stepLabel } = options;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 100 || signal.aborted) {
      throw new MinerUError("timeout", `MinerU timed out before ${stepLabel}`);
    }

    let verifiedAddresses: VerifiedAddress[] = [];
    try {
      verifiedAddresses = await assertPublicEndpointUrl(url, {
        resolveDns: fetcher === fetch && !options.allowPrivateResolve,
        // Never allow ALLOW_PRIVATE_AI_ENDPOINTS to weaken MinerU SSRF defenses
        allowPrivate: false,
      });
    } catch (error) {
      // Only treat invalid/private endpoints as non-retryable config errors;
      // transient DNS resolution failures (networkError) should fall through to retry.
      if (error instanceof ResumeImportError && error.code === "invalidEndpoint") {
        throw new MinerUError(
          "invalid_config",
          `Blocked unsafe MinerU URL during ${stepLabel}: ${sanitizeUrlForLog(url)}`
        );
      }
      lastError = error;
      if (attempt === maxRetries) {
        throw new MinerUError(
          "network_error",
          `MinerU DNS resolution failed during ${stepLabel}`
        );
      }
      const delayMs = Math.min(350 * (attempt + 1), Math.max(0, deadlineMs - Date.now() - 200));
      if (delayMs > 0) {
        await sleepAbortable(delayMs, signal).catch(() => {
          throw new MinerUError("timeout", `MinerU timed out during ${stepLabel}`);
        });
      }
      continue;
    }

    const requestSignal = combineAbortSignals([
      signal,
      AbortSignal.timeout(Math.min(remainingMs, 15_000)),
    ]);

    try {
      const fetchInit: RequestInit = {
        ...init,
        signal: requestSignal,
        redirect: "manual",
      };
      const response =
        fetcher === fetch && verifiedAddresses.length > 0
          ? await fetchWithPinnedAddresses(url, fetchInit, verifiedAddresses)
          : await fetcher(url, fetchInit);

      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => {});
        throw new MinerUError(
          "invalid_response",
          `Unexpected redirect (${response.status}) during ${stepLabel}`,
          { httpStatus: response.status }
        );
      }

      if (response.ok || !RETRYABLE_STATUSES.has(response.status) || attempt === maxRetries) {
        return response;
      }

      await response.body?.cancel().catch(() => {});
      const delayMs = Math.min(350 * (attempt + 1), Math.max(0, deadlineMs - Date.now() - 200));
      if (delayMs > 0) {
        await sleepAbortable(delayMs, signal).catch(() => {
          throw new MinerUError("timeout", `MinerU timed out during ${stepLabel}`);
        });
      }
    } catch (error) {
      lastError = error;
      if (error instanceof MinerUError) throw error;
      if (signal.aborted || Date.now() >= deadlineMs) {
        throw new MinerUError("timeout", `MinerU timed out during ${stepLabel}`);
      }
      if (attempt === maxRetries) {
        if (isAbortOrTimeout(error)) {
          throw new MinerUError("timeout", `MinerU request timed out during ${stepLabel}`);
        }
        throw new MinerUError(
          "network_error",
          `MinerU network error during ${stepLabel}: ${
            error instanceof Error ? error.message : "unknown"
          }`
        );
      }
      const delayMs = Math.min(350 * (attempt + 1), Math.max(0, deadlineMs - Date.now() - 200));
      if (delayMs > 0) {
        await sleepAbortable(delayMs, signal).catch(() => {
          throw new MinerUError("timeout", `MinerU timed out during ${stepLabel}`);
        });
      }
    }
  }

  throw new MinerUError(
    "network_error",
    `MinerU failed during ${stepLabel}: ${
      lastError instanceof Error ? lastError.message : "unknown"
    }`
  );
}

async function readBoundedBytes(
  response: Response,
  maxBytes: number,
  stepLabel: string
): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length") || "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new MinerUError(
      "zip_error",
      `MinerU response exceeded ${maxBytes} bytes during ${stepLabel}`
    );
  }

  if (!response.body) {
    throw new MinerUError("zip_error", `Empty response body during ${stepLabel}`);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new MinerUError(
          "zip_error",
          `MinerU download exceeded ${maxBytes} bytes during ${stepLabel}`
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
}

/**
 * Extracts structured Markdown from one or more PDF/image files via MinerU v4
 * Precision Parsing Batch API (`file-urls/batch` -> OSS `PUT` -> `extract-results/batch` -> ZIP `full.md`).
 *
 * Security & resilience:
 * - API token is only ever sent to `config.baseUrl` via Bearer header, never to OSS or CDN URLs.
 * - Presigned OSS PUT explicitly omits `Content-Type` per MinerU v4 specification.
 * - All endpoints and returned upload/download URLs are checked against SSRF rules.
 * - Logs never contain API tokens, presigned query params, or user resume text.
 */
export async function extractMarkdownWithMinerU(
  files: MinerUInputFile[],
  options?: {
    config?: MinerUConfig;
    fetcher?: typeof fetch;
    signal?: AbortSignal;
  }
): Promise<MinerUExtractionResult> {
  const startedAt = Date.now();
  const config = options?.config ?? loadMinerUConfig();
  const fetcher = options?.fetcher ?? fetch;

  if (!config.enabled) {
    throw new MinerUError("disabled", "MinerU is not enabled");
  }
  if (!files.length || files.length > MAX_MINERU_BATCH_FILES) {
    throw new MinerUError(
      "invalid_input",
      `MinerU batch file count must be between 1 and ${MAX_MINERU_BATCH_FILES}`
    );
  }
  for (const file of files) {
    if (!file.data || file.data.length === 0 || file.data.length > MAX_MINERU_FILE_BYTES) {
      throw new MinerUError("invalid_input", "Invalid or oversized file for MinerU");
    }
  }

  const deadlineMs = startedAt + config.timeoutMs;
  const overallSignal = combineAbortSignals([
    AbortSignal.timeout(config.timeoutMs),
    ...(options?.signal ? [options.signal] : []),
  ]);

  const authHeaders: Record<string, string> = {
    Authorization: `Bearer ${config.apiKey}`,
    "Content-Type": "application/json",
  };

  // Step 1: Request presigned batch upload URLs
  const sanitizedFiles = files.map((file, index) => ({
    safeName: sanitizeFilename(file.name, index),
    dataId: `r${index}`,
    isOcr: file.isOcr ?? false,
    data: file.data,
  }));

  const batchUrl = `${config.baseUrl}/api/v4/file-urls/batch`;
  const batchRes = await fetchWithRetry(
    batchUrl,
    {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        model_version: config.modelVersion,
        enable_formula: false,
        enable_table: true,
        language: config.language,
        files: sanitizedFiles.map((f) => ({
          name: f.safeName,
          is_ocr: f.isOcr,
          data_id: f.dataId,
        })),
      }),
    },
    { fetcher, signal: overallSignal, deadlineMs, maxRetries: 1, stepLabel: "file-urls/batch" }
  );

  if (!batchRes.ok) {
    await batchRes.body?.cancel().catch(() => {});
    const reason: MinerUErrorReason =
      batchRes.status === 401 || batchRes.status === 403
        ? "auth_failed"
        : batchRes.status === 429
          ? "rate_limited"
          : "extract_failed";
    throw new MinerUError(
      reason,
      `MinerU batch creation HTTP ${batchRes.status}`,
      { httpStatus: batchRes.status }
    );
  }

  const batchJson = asRecord(
    await readBoundedResponseJson(batchRes, 2 * 1024 * 1024).catch(() => null)
  );
  if (batchJson.code !== 0) {
    const msg = typeof batchJson.msg === "string" ? batchJson.msg : "unknown";
    const apiCode = batchJson.code as string | number | undefined;
    throw new MinerUError(
      classifyApiErrorCode(apiCode, msg),
      `MinerU batch creation rejected: ${msg}`,
      {
        apiCode,
        traceId: typeof batchJson.trace_id === "string" ? batchJson.trace_id : undefined,
      }
    );
  }

  const batchData = asRecord(batchJson.data);
  const batchId = typeof batchData.batch_id === "string" ? batchData.batch_id.trim() : "";
  const fileUrls = Array.isArray(batchData.file_urls)
    ? batchData.file_urls.filter((u): u is string => typeof u === "string" && u.length > 0)
    : [];

  if (!batchId || fileUrls.length !== sanitizedFiles.length) {
    throw new MinerUError(
      "invalid_response",
      "MinerU batch response missing batch_id or upload URLs"
    );
  }

  // Step 2: Upload binary files directly to presigned OSS URLs WITHOUT Content-Type or Bearer token
  await Promise.all(
    sanitizedFiles.map(async (item, index) => {
      const uploadUrl = fileUrls[index];
      const uploadRes = await fetchWithRetry(
        uploadUrl,
        {
          method: "PUT",
          body: new Uint8Array(
            item.data.buffer,
            item.data.byteOffset,
            item.data.byteLength
          ),
        },
        {
          fetcher,
          signal: overallSignal,
          deadlineMs,
          maxRetries: 1,
          stepLabel: `oss-upload[${index}]`,
        }
      );

      if (!uploadRes.ok) {
        await uploadRes.body?.cancel().catch(() => {});
        throw new MinerUError(
          "upload_failed",
          `MinerU OSS upload HTTP ${uploadRes.status} for file #${index + 1}`,
          { httpStatus: uploadRes.status }
        );
      }
      await uploadRes.body?.cancel().catch(() => {});
    })
  );

  // Step 3: Poll batch extraction results with adaptive intervals until done/failed/timeout
  const resultUrl = `${config.baseUrl}/api/v4/extract-results/batch/${encodeURIComponent(batchId)}`;
  let completedZipUrls: string[] | null = null;
  let pollAttempt = 0;

  while (!completedZipUrls) {
    if (Date.now() >= deadlineMs || overallSignal.aborted) {
      throw new MinerUError("timeout", "MinerU extraction polling timed out");
    }

    const effectiveMaxPollMs = Math.max(
      MAX_MINERU_POLL_INTERVAL_MS,
      config.pollIntervalMs * 2
    );
    const pollDelay =
      pollAttempt === 0
        ? config.pollIntervalMs
        : Math.min(
            effectiveMaxPollMs,
            Math.round(config.pollIntervalMs * Math.min(2.5, 1 + pollAttempt * 0.25))
          );

    if (pollDelay > 0) {
      await sleepAbortable(
        Math.min(pollDelay, Math.max(0, deadlineMs - Date.now() - 100)),
        overallSignal
      ).catch(() => {
        throw new MinerUError("timeout", "MinerU extraction polling timed out");
      });
    }
    pollAttempt += 1;

    const pollRes = await fetchWithRetry(
      resultUrl,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${config.apiKey}` },
      },
      {
        fetcher,
        signal: overallSignal,
        deadlineMs,
        maxRetries: 1,
        stepLabel: "extract-results/batch",
      }
    );

    if (!pollRes.ok) {
      await pollRes.body?.cancel().catch(() => {});
      const reason: MinerUErrorReason =
        pollRes.status === 401 || pollRes.status === 403
          ? "auth_failed"
          : pollRes.status === 429
            ? "rate_limited"
            : "extract_failed";
      throw new MinerUError(
        reason,
        `MinerU poll HTTP ${pollRes.status}`,
        { httpStatus: pollRes.status }
      );
    }

    const pollJson = asRecord(
      await readBoundedResponseJson(pollRes, 2 * 1024 * 1024).catch(() => null)
    );
    if (pollJson.code !== 0) {
      const msg = typeof pollJson.msg === "string" ? pollJson.msg : "unknown";
      const apiCode = pollJson.code as string | number | undefined;
      throw new MinerUError(
        classifyApiErrorCode(apiCode, msg),
        `MinerU poll rejected: ${msg}`,
        {
          apiCode,
          traceId: typeof pollJson.trace_id === "string" ? pollJson.trace_id : undefined,
        }
      );
    }

    const results = Array.isArray(asRecord(pollJson.data).extract_result)
      ? (asRecord(pollJson.data).extract_result as unknown[]).map(asRecord)
      : [];

    if (results.length < sanitizedFiles.length) {
      continue;
    }

    // Match returned records back to original upload order via data_id or file_name.
    const ordered: Record<string, unknown>[] = [];
    for (let i = 0; i < sanitizedFiles.length; i += 1) {
      const expected = sanitizedFiles[i];
      const matched =
        results.find((r) => r.data_id === expected.dataId) ??
        results.find((r) => r.file_name === expected.safeName) ??
        results[i];
      if (matched) ordered.push(matched);
    }

    if (ordered.length !== sanitizedFiles.length) {
      continue;
    }

    let allDone = true;
    const urls: string[] = [];

    for (const entry of ordered) {
      const state = typeof entry.state === "string" ? entry.state.toLowerCase() : "";
      if (state === "failed") {
        const errMsg =
          typeof entry.err_msg === "string" && entry.err_msg.trim()
            ? entry.err_msg.trim()
            : "extraction failed";
        throw new MinerUError("extract_failed", `MinerU task failed: ${errMsg}`, {
          traceId: typeof pollJson.trace_id === "string" ? pollJson.trace_id : undefined,
        });
      }
      if (state === "done" || state === "success") {
        const zipUrl =
          typeof entry.full_zip_url === "string" ? entry.full_zip_url.trim() : "";
        if (!zipUrl) {
          throw new MinerUError(
            "invalid_response",
            "MinerU returned done state without full_zip_url"
          );
        }
        urls.push(zipUrl);
      } else if (ACTIVE_POLL_STATES.has(state)) {
        allDone = false;
      } else {
        throw new MinerUError(
          "invalid_response",
          `Unexpected MinerU task state: ${state || "<empty>"}`
        );
      }
    }

    if (allDone) {
      completedZipUrls = urls;
    }
  }

  // Step 4: Download result ZIP(s) and extract `full.md` safely in memory
  const markdownParts = await Promise.all(
    completedZipUrls.map(async (zipUrl, index) => {
      const zipRes = await fetchWithRetry(
        zipUrl,
        { method: "GET" },
        {
          fetcher,
          signal: overallSignal,
          deadlineMs,
          maxRetries: 1,
          stepLabel: `zip-download[${index}]`,
        }
      );

      if (!zipRes.ok) {
        await zipRes.body?.cancel().catch(() => {});
        throw new MinerUError(
          "zip_error",
          `MinerU ZIP download HTTP ${zipRes.status} for file #${index + 1}`,
          { httpStatus: zipRes.status }
        );
      }

      const zipBuffer = await readBoundedBytes(
        zipRes,
        MAX_MINERU_ZIP_BYTES,
        `zip-download[${index}]`
      );

      try {
        const { markdown } = extractMarkdownFromZip(zipBuffer, {
          maxOutputBytes: DEFAULT_MAX_ZIP_MARKDOWN_BYTES,
        });
        return sanitizeExtractedMarkdown(markdown);
      } catch (error) {
        if (error instanceof ZipExtractError) {
          throw new MinerUError("zip_error", `MinerU ZIP extract failed: ${error.reason}`);
        }
        throw new MinerUError("zip_error", "MinerU ZIP extract failed");
      }
    })
  );

  const combined = sanitizeExtractedMarkdown(
    markdownParts.filter(Boolean).join("\n\n---\n\n")
  );
  const nonWsCount = combined.replace(/\s+/g, "").length;
  if (nonWsCount < MIN_MINERU_MARKDOWN_NON_WS_CHARS) {
    throw new MinerUError(
      "empty_markdown",
      "MinerU extracted empty or insufficient Markdown text"
    );
  }

  return {
    markdown: combined,
    batchId,
    modelVersion: config.modelVersion,
    fileCount: files.length,
    elapsedMs: Date.now() - startedAt,
  };
}
