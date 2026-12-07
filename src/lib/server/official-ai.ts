import { existsSync, readFileSync } from "node:fs";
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
}

function parseBoolEnv(raw?: string): boolean | undefined {
  if (raw === undefined) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  return undefined;
}

function readConfigFile(): OfficialAIRawConfig {
  const candidates: string[] = [];
  const configuredPath = process.env.OFFICIAL_AI_CONFIG_PATH?.trim();
  if (configuredPath) {
    candidates.push(resolve(configuredPath));
  } else {
    candidates.push(resolve(process.cwd(), "config/official-ai.local.json"));
    candidates.push(resolve(process.cwd(), "config/official-ai.json"));
  }

  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    try {
      const content = readFileSync(filePath, "utf8");
      const parsed = JSON.parse(content);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as OfficialAIRawConfig;
      }
    } catch (error) {
      console.error(`[official-ai] Failed to read config file ${filePath}:`, error);
      return {};
    }
  }
  return {};
}

function normalizePdfMode(
  raw: unknown,
  protocol: AIProtocol,
  hasPdfModel: boolean,
): PdfSupportMode {
  if (!hasPdfModel) return "none";
  if (raw === "none") return "none";
  if (raw === "native") {
    return protocolSupportsNativePdf(protocol) ? "native" : "image";
  }
  if (raw === "image") return "image";
  return inferPdfModeForProtocol(protocol, true);
}

export function loadOfficialAIConfig(): OfficialAIConfig {
  const fileConfig = readConfigFile();

  const enabledEnv = parseBoolEnv(process.env.OFFICIAL_AI_ENABLED);
  const rawEnabled = enabledEnv ?? fileConfig.enabled === true;

  const rawProvider = (
    process.env.OFFICIAL_AI_UPSTREAM_PROVIDER ??
    fileConfig.upstreamProvider ??
    "openai"
  ).trim();
  const upstreamProvider: UserAIProvider = AI_PROVIDERS.includes(
    rawProvider as UserAIProvider,
  )
    ? (rawProvider as UserAIProvider)
    : "openai";

  const preset = AI_PROVIDER_DEFINITIONS[upstreamProvider];
  const rawProtocol = (
    process.env.OFFICIAL_AI_PROTOCOL ??
    fileConfig.protocol ??
    preset.protocol
  ).trim();
  const protocol: AIProtocol = preset.protocols.includes(rawProtocol as AIProtocol)
    ? (rawProtocol as AIProtocol)
    : preset.protocol;

  const baseUrl = (
    process.env.OFFICIAL_AI_BASE_URL ??
    fileConfig.baseUrl ??
    preset.baseUrl
  )
    .trim()
    .replace(/\/+$/, "");

  const apiKey = (
    process.env.OFFICIAL_AI_API_KEY ??
    fileConfig.apiKey ??
    ""
  ).trim();

  const textModel = (
    process.env.OFFICIAL_AI_TEXT_MODEL ??
    fileConfig.textModel ??
    ""
  ).trim();

  const pdfModel = (
    process.env.OFFICIAL_AI_PDF_MODEL ??
    fileConfig.pdfModel ??
    ""
  ).trim();

  const displayName = (
    process.env.OFFICIAL_AI_DISPLAY_NAME ??
    fileConfig.displayName ??
    "Nam简历 官方免费 AI"
  ).trim();

  const description = (
    process.env.OFFICIAL_AI_DESCRIPTION ??
    fileConfig.description ??
    "开箱即用，无需配置 API Key，由服务端统一托管提供免费 AI 服务。"
  ).trim();

  const textModelName = (
    process.env.OFFICIAL_AI_TEXT_MODEL_NAME ??
    fileConfig.textModelName ??
    "官方免费模型"
  ).trim();

  const pdfModelName = (
    process.env.OFFICIAL_AI_PDF_MODEL_NAME ??
    fileConfig.pdfModelName ??
    "官方免费多模态模型"
  ).trim();

  const rawPdfMode = (
    process.env.OFFICIAL_AI_PDF_MODE ??
    fileConfig.pdfMode ??
    ""
  ).trim();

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
      "[official-ai] Official AI is enabled in config, but apiKey, baseUrl, or textModel is missing/invalid. Keeping official service disabled.",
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
  if (!config.enabled) {
    return {
      enabled: false,
      displayName: config.displayName,
      description: config.description,
      models: [],
      defaultTextModelId: null,
      defaultPdfModelId: null,
    };
  }

  const sameModel =
    !config.pdfModel || config.pdfModel === config.textModel;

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
  };
}

/**
 * Server-only resolution from an official virtual slot to the real upstream connection.
 */
export function resolveOfficialAIConnection(modelSlot: string): AIConnection {
  const config = loadOfficialAIConfig();
  if (!config.enabled) {
    throw new ResumeImportError("configRequired", 503);
  }

  const slot = modelSlot.trim();
  let targetModel = config.textModel;
  if (slot === OFFICIAL_PDF_MODEL_SLOT) {
    if (!config.pdfModel || config.pdfMode === "none") {
      throw new ResumeImportError("configRequired", 503);
    }
    targetModel = config.pdfModel;
  } else if (
    slot !== OFFICIAL_DEFAULT_MODEL_SLOT &&
    slot !== OFFICIAL_TEXT_MODEL_SLOT
  ) {
    throw new ResumeImportError("invalidProvider", 400);
  }

  return {
    provider: config.upstreamProvider,
    protocol: config.protocol,
    apiKey: config.apiKey,
    model: targetModel,
    baseUrl: config.baseUrl,
  };
}

export function handleOfficialAIStatusRequest(): Response {
  return Response.json(getPublicOfficialAIStatus(), {
    status: 200,
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
    },
  });
}
