import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import {
  AI_PROVIDERS,
  AI_PROVIDER_DEFINITIONS,
  inferPdfModeForProtocol,
  isValidBaseUrl,
  protocolSupportsNativePdf,
  type AIConnection,
  type AIProtocol,
  type PdfSupportMode,
  type UserAIProvider,
} from "../../config/ai-models";
import { ResumeImportError } from "../resume-import-schema";
import { getOfficialAIQuotaStatus } from "./ai-quota";
import { loadMinerUConfig } from "./mineru";

export const OFFICIAL_DEFAULT_MODEL_SLOT = "official:default";
export const OFFICIAL_TEXT_MODEL_SLOT = "official:text";
export const OFFICIAL_PDF_MODEL_SLOT = "official:pdf";

export interface OfficialAIRawConfig {
  enabled?: boolean;
  displayName?: string;
  description?: string;
  upstreamProvider?: string;
  protocol?: string;
  baseUrl?: string;
  apiKey?: string;
  textModel?: string;
  textModelName?: string;
  pdfModel?: string;
  pdfModelName?: string;
  pdfMode?: PdfSupportMode;
}

export interface OfficialAIConfig {
  enabled: boolean;
  displayName: string;
  description: string;
  upstreamProvider: UserAIProvider;
  protocol: AIProtocol;
  baseUrl: string;
  apiKey: string;
  textModel: string;
  textModelName: string;
  pdfModel: string;
  pdfModelName: string;
  pdfMode: PdfSupportMode;
}

export interface OfficialAIPublicModel {
  id: string;
  slot: string;
  name: string;
  protocol: AIProtocol;
  supportsPdf: boolean;
  pdfMode: PdfSupportMode;
  recommended?: boolean;
}

export interface OfficialAIPublicStatus {
  enabled: boolean;
  displayName: string;
  description: string;
  models: OfficialAIPublicModel[];
  defaultTextModelId: string | null;
  defaultPdfModelId: string | null;
  mineruEnabled?: boolean;
  mineruAllowByok?: boolean;
  quota?: {
    userUsed: number;
    userLimit: number;
    userRemaining: number;
    dateUtc: string;
  };
}

let cachedConfigFile: {
  path: string;
  mtimeMs: number;
  data: OfficialAIRawConfig;
} | null = null;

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

function readConfigFile(): OfficialAIRawConfig {
  const candidates: string[] = [];
  const configuredPath = readNonEmptyEnv("OFFICIAL_AI_CONFIG_PATH");
  if (configuredPath) {
    candidates.push(resolve(configuredPath));
  } else {
    candidates.push(resolve(process.cwd(), "config/official-ai.local.json"));
    candidates.push(resolve(process.cwd(), "config/official-ai.json"));
  }

  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      const stat = statSync(filePath);
      if (
        cachedConfigFile &&
        cachedConfigFile.path === filePath &&
        cachedConfigFile.mtimeMs === stat.mtimeMs
      ) {
        return cachedConfigFile.data;
      }
      const content = readFileSync(filePath, "utf8");
      const parsed = JSON.parse(content);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const data = parsed as OfficialAIRawConfig;
        cachedConfigFile = { path: filePath, mtimeMs: stat.mtimeMs, data };
        return data;
      }
    } catch (error) {
      console.error(`[official-ai] Failed to read config file ${filePath}:`, error);
      return {};
    }
  }
  cachedConfigFile = null;
  return {};
}

function normalizePdfMode(
  raw: unknown,
  protocol: AIProtocol,
  hasPdfModel: boolean
): PdfSupportMode {
  if (!hasPdfModel) return "none";
  if (raw === "none") return "none";
  if (raw === "native") {
    return protocolSupportsNativePdf(protocol) ? "native" : "image";
  }
  if (raw === "image") return "image";
  return inferPdfModeForProtocol(protocol, true);
}

function readConfigString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function loadOfficialAIConfig(): OfficialAIConfig {
  const fileConfig = readConfigFile();

  // Treat empty/whitespace env vars as unset so mounted config files work cleanly.
  const enabledEnv = parseBoolEnv(process.env.OFFICIAL_AI_ENABLED);
  const rawEnabled = enabledEnv ?? fileConfig.enabled === true;

  const rawProvider =
    readNonEmptyEnv("OFFICIAL_AI_UPSTREAM_PROVIDER") ??
    readConfigString(fileConfig.upstreamProvider) ??
    "openai";
  const upstreamProvider: UserAIProvider = AI_PROVIDERS.includes(
    rawProvider as UserAIProvider
  )
    ? (rawProvider as UserAIProvider)
    : "openai";

  const preset = AI_PROVIDER_DEFINITIONS[upstreamProvider];
  const rawProtocol =
    readNonEmptyEnv("OFFICIAL_AI_PROTOCOL") ??
    readConfigString(fileConfig.protocol) ??
    preset.protocol;
  const protocol: AIProtocol = preset.protocols.includes(rawProtocol as AIProtocol)
    ? (rawProtocol as AIProtocol)
    : preset.protocol;

  const baseUrl = (
    readNonEmptyEnv("OFFICIAL_AI_BASE_URL") ??
    readConfigString(fileConfig.baseUrl) ??
    preset.baseUrl
  ).replace(/\/+$/, "");

  const apiKey =
    readNonEmptyEnv("OFFICIAL_AI_API_KEY") ??
    readConfigString(fileConfig.apiKey) ??
    "";

  const textModel =
    readNonEmptyEnv("OFFICIAL_AI_TEXT_MODEL") ??
    readConfigString(fileConfig.textModel) ??
    "";

  const pdfModel =
    readNonEmptyEnv("OFFICIAL_AI_PDF_MODEL") ??
    readConfigString(fileConfig.pdfModel) ??
    "";

  const displayName =
    readNonEmptyEnv("OFFICIAL_AI_DISPLAY_NAME") ??
    readConfigString(fileConfig.displayName) ??
    "Nam简历 官方免费 AI";

  const description =
    readNonEmptyEnv("OFFICIAL_AI_DESCRIPTION") ??
    readConfigString(fileConfig.description) ??
    "开箱即用，无需配置 API Key，由服务端统一托管提供免费 AI 服务。";

  const textModelName =
    readNonEmptyEnv("OFFICIAL_AI_TEXT_MODEL_NAME") ??
    readConfigString(fileConfig.textModelName) ??
    "官方免费模型";

  const pdfModelName =
    readNonEmptyEnv("OFFICIAL_AI_PDF_MODEL_NAME") ??
    readConfigString(fileConfig.pdfModelName) ??
    "官方免费多模态模型";

  const rawPdfMode =
    readNonEmptyEnv("OFFICIAL_AI_PDF_MODE") ??
    readConfigString(fileConfig.pdfMode) ??
    "";

  const hasPdfModel = Boolean(pdfModel);
  const pdfMode = normalizePdfMode(rawPdfMode || undefined, protocol, hasPdfModel);

  const isValid =
    rawEnabled &&
    Boolean(apiKey) &&
    Boolean(textModel) &&
    isValidBaseUrl(baseUrl) &&
    !/[\r\n]/.test(apiKey);

  if (rawEnabled && !isValid) {
    console.warn(
      "[official-ai] Official AI is enabled in config, but apiKey, baseUrl, or textModel is missing/invalid. Keeping official service disabled."
    );
  }

  return {
    enabled: isValid,
    displayName,
    description,
    upstreamProvider,
    protocol,
    baseUrl,
    apiKey,
    textModel,
    textModelName,
    pdfModel,
    pdfModelName,
    pdfMode,
  };
}

/**
 * Safe public status returned to the browser.
 * NEVER includes apiKey, baseUrl, or raw internal upstream model credentials.
 */
export function getPublicOfficialAIStatus(): OfficialAIPublicStatus {
  const config = loadOfficialAIConfig();
  const mineruConfig = loadMinerUConfig();
  const mineruEnabled = mineruConfig.enabled;
  const mineruAllowByok = mineruConfig.enabled && mineruConfig.allowByok === true;
  if (!config.enabled) {
    return {
      enabled: false,
      displayName: config.displayName,
      description: config.description,
      models: [],
      defaultTextModelId: null,
      defaultPdfModelId: null,
      mineruEnabled,
      mineruAllowByok,
    };
  }

  const sameModel = !config.pdfModel || config.pdfModel === config.textModel;

  if (sameModel) {
    const supportsPdf = config.pdfMode !== "none";
    const id = OFFICIAL_DEFAULT_MODEL_SLOT;
    return {
      enabled: true,
      displayName: config.displayName,
      description: config.description,
      models: [
        {
          id,
          slot: id,
          name: config.textModelName,
          protocol: config.protocol,
          supportsPdf,
          pdfMode: config.pdfMode,
          recommended: true,
        },
      ],
      defaultTextModelId: id,
      defaultPdfModelId: supportsPdf ? id : null,
      mineruEnabled,
      mineruAllowByok,
    };
  }

  const models: OfficialAIPublicModel[] = [
    {
      id: OFFICIAL_TEXT_MODEL_SLOT,
      slot: OFFICIAL_TEXT_MODEL_SLOT,
      name: config.textModelName,
      protocol: config.protocol,
      supportsPdf: false,
      pdfMode: "none",
      recommended: true,
    },
  ];

  let defaultPdfModelId: string | null = null;
  if (config.pdfMode !== "none") {
    models.push({
      id: OFFICIAL_PDF_MODEL_SLOT,
      slot: OFFICIAL_PDF_MODEL_SLOT,
      name: config.pdfModelName,
      protocol: config.protocol,
      supportsPdf: true,
      pdfMode: config.pdfMode,
    });
    defaultPdfModelId = OFFICIAL_PDF_MODEL_SLOT;
  }

  return {
    enabled: true,
    displayName: config.displayName,
    description: config.description,
    models,
    defaultTextModelId: OFFICIAL_TEXT_MODEL_SLOT,
    defaultPdfModelId,
    mineruEnabled,
    mineruAllowByok,
  };
}

/**
 * Server-only resolution from an official virtual slot to the real upstream connection.
 */
export function resolveOfficialAIConnection(
  modelSlot: string,
  options?: { requirePdf?: boolean; requireNativePdf?: boolean }
): AIConnection {
  const config = loadOfficialAIConfig();
  if (!config.enabled) {
    throw new ResumeImportError("configRequired", 503);
  }

  const slot = modelSlot.trim();
  const sameModel = !config.pdfModel || config.pdfModel === config.textModel;
  let targetModel = config.textModel;

  if (slot === OFFICIAL_PDF_MODEL_SLOT) {
    if (!config.pdfModel || config.pdfMode === "none") {
      throw new ResumeImportError("configRequired", 503);
    }
    targetModel = config.pdfModel;
  } else if (slot === OFFICIAL_DEFAULT_MODEL_SLOT) {
    if (options?.requirePdf && config.pdfMode === "none") {
      throw new ResumeImportError("invalidRequest", 400);
    }
    targetModel = config.textModel;
  } else if (slot === OFFICIAL_TEXT_MODEL_SLOT) {
    if (options?.requirePdf && (!sameModel || config.pdfMode === "none")) {
      throw new ResumeImportError("invalidRequest", 400);
    }
    targetModel = config.textModel;
  } else {
    throw new ResumeImportError("invalidProvider", 400);
  }

  if (options?.requireNativePdf && config.pdfMode !== "native") {
    throw new ResumeImportError("invalidRequest", 400);
  }

  return {
    provider: config.upstreamProvider,
    protocol: config.protocol,
    apiKey: config.apiKey,
    model: targetModel,
    baseUrl: config.baseUrl,
  };
}

export function handleOfficialAIStatusRequest(userId?: string): Response {
  const status = getPublicOfficialAIStatus();
  if (status.enabled && userId) {
    try {
      const q = getOfficialAIQuotaStatus(userId);
      status.quota = {
        userUsed: q.userUsed,
        userLimit: q.userLimit,
        userRemaining: q.userRemaining,
        dateUtc: q.dateUtc,
      };
    } catch {
      // Keep status endpoint resilient if DB is unavailable during isolated tests
    }
  }
  return Response.json(status, {
    status: 200,
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
    },
  });
}

export function resetOfficialAIConfigCache(): void {
  cachedConfigFile = null;
}
