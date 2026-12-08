import { ORCA_REFERRAL_URL } from "./orcarouter";

export const OFFICIAL_AI_PROVIDER = "official" as const;

export const AI_PROVIDERS = [
  "orcarouter",
  "openai",
  "gemini",
  "deepseek",
  "anthropic",
  "qwen",
  "doubao",
] as const;

export const VISIBLE_AI_PROVIDERS = [
  "openai",
  "gemini",
  "deepseek",
  "anthropic",
  "qwen",
  "doubao",
] as const;

export type UserAIProvider = (typeof AI_PROVIDERS)[number];
export type VisibleUserAIProvider = (typeof VISIBLE_AI_PROVIDERS)[number];
export type AIProvider = UserAIProvider | typeof OFFICIAL_AI_PROVIDER;
export const ALL_AI_PROVIDERS = [OFFICIAL_AI_PROVIDER, ...AI_PROVIDERS] as const;

export type AIProtocol =
  | "chat-completions"
  | "responses"
  | "gemini"
  | "anthropic";

/**
 * - "native": Model natively accepts raw PDF binary input via protocol
 *             (Gemini inlineData, Anthropic document block, OpenAI Responses input_file).
 * - "image":  Model accepts vision/image input; PDF pages are rendered to images client-side.
 * - "none":   Text-only or capability cannot be reliably determined (safe default).
 */
export type PdfSupportMode = "native" | "image" | "none";

export type ModelCapabilitySource =
  | "builtin"
  | "provider-catalog"
  | "public-catalog"
  | "heuristic"
  | "official"
  | "unknown";

/**
 * Providers accepting more than a pasted API key carry the credential source
 * on the model profile instead of inventing a second provider entry: the
 * repository shares one credential per provider.
 */
export type AIAuthMethod = "api-key" | "oauth";
export const AI_AUTH_METHODS = ["api-key", "oauth"] as const;

export interface AIConnection {
  provider: AIProvider;
  protocol: AIProtocol;
  apiKey: string;
  model: string;
  baseUrl: string;
}

export interface AIModelProfile extends AIConnection {
  id: string;
  name: string;
  supportsPdf: boolean;
  /** How PDF parsing is executed for this model ("native" | "image" | "none"). */
  pdfMode?: PdfSupportMode;
  /** Origin of the capability classification. */
  capabilitySource?: ModelCapabilitySource;
  /** Only meaningful for providers listed in AUTH_METHOD_PROVIDERS. */
  authMethod?: AIAuthMethod;
  /** Monotonic credential generation; protects reauthentication from stale failures. */
  generation?: number;
  /** Set when OrcaRouter refused this exact credential generation. */
  needsReauth?: boolean;
}

export interface AISettingsData {
  models: AIModelProfile[];
  textModelId: string | null;
  pdfModelId: string | null;
  userExplicitTextUnassigned?: boolean;
  userExplicitPdfUnassigned?: boolean;
}

export interface BuiltinAIModel {
  id: string;
  name: string;
  descriptionKey: string;
  supportsPdf: boolean;
  pdfMode?: PdfSupportMode;
  recommended?: boolean;
  protocol?: AIProtocol;
}

interface ProviderDefinition {
  name: string;
  baseUrl: string;
  protocol: AIProtocol;
  protocols: readonly AIProtocol[];
  defaultModel: string;
  pdfModel: string;
  keyUrl: string;
  /** Providers offering a sign-in flow next to the pasted API key. */
  authMethods?: readonly AIAuthMethod[];
}

export const AI_PROVIDER_DEFINITIONS: Record<AIProvider, ProviderDefinition> = {
  official: {
    name: "官方免费 AI",
    baseUrl: "",
    protocol: "chat-completions",
    protocols: ["chat-completions", "responses", "gemini", "anthropic"],
    defaultModel: "",
    pdfModel: "",
    keyUrl: "",
  },
  openai: {
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    protocol: "chat-completions",
    protocols: ["chat-completions", "responses"],
    defaultModel: "",
    pdfModel: "",
    keyUrl: "https://platform.openai.com/api-keys",
  },
  qwen: {
    name: "Qwen",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    protocol: "chat-completions",
    protocols: ["chat-completions"],
    defaultModel: "qwen3-vl-plus",
    pdfModel: "qwen3-vl-plus",
    keyUrl: "https://bailian.console.aliyun.com",
  },
  doubao: {
    name: "Doubao",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    protocol: "chat-completions",
    protocols: ["chat-completions"],
    defaultModel: "",
    pdfModel: "",
    keyUrl: "https://console.volcengine.com/ark",
  },
  deepseek: {
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    protocol: "chat-completions",
    protocols: ["chat-completions"],
    defaultModel: "deepseek-flash",
    pdfModel: "deepseek-flash",
    keyUrl: "https://platform.deepseek.com",
  },
  gemini: {
    name: "Gemini",
    baseUrl: "https://generativelanguage.googleapis.com",
    protocol: "gemini",
    protocols: ["gemini"],
    defaultModel: "gemini-flash-latest",
    pdfModel: "gemini-flash-latest",
    keyUrl: "https://aistudio.google.com/app/apikey",
  },
  anthropic: {
    name: "Claude",
    baseUrl: "https://api.anthropic.com/v1",
    protocol: "anthropic",
    protocols: ["anthropic"],
    defaultModel: "",
    pdfModel: "",
    keyUrl: "https://console.anthropic.com/settings/keys",
  },
  orcarouter: {
    name: "OrcaRouter",
    baseUrl: "https://api.orcarouter.ai/v1",
    protocol: "chat-completions",
    protocols: ["chat-completions"],
    defaultModel: "",
    pdfModel: "",
    keyUrl: ORCA_REFERRAL_URL,
    authMethods: ["api-key", "oauth"],
  },
};

export const BUILTIN_AI_MODELS: Record<AIProvider, readonly BuiltinAIModel[]> =
  {
    official: [],
    openai: [
      {
        id: "gpt-5.6-sol",
        name: "GPT-5.6 Sol",
        descriptionKey: "modelDescriptions.writingAndParsing",
        supportsPdf: true,
        pdfMode: "native",
        recommended: true,
        protocol: "responses",
      },
      {
        id: "gpt-5.6-terra",
        name: "GPT-5.6 Terra",
        descriptionKey: "modelDescriptions.balancedQualitySpeedCost",
        supportsPdf: true,
        pdfMode: "native",
        protocol: "responses",
      },
      {
        id: "gpt-5.6-luna",
        name: "GPT-5.6 Luna",
        descriptionKey: "modelDescriptions.fastEveryday",
        supportsPdf: true,
        pdfMode: "native",
        protocol: "responses",
      },
    ],
    qwen: [
      {
        id: "qwen3.8-max",
        name: "Qwen 3.8 Max",
        descriptionKey: "modelDescriptions.flagshipVision",
        supportsPdf: true,
        pdfMode: "image",
        recommended: true,
      },
      {
        id: "qwen3.7-plus",
        name: "Qwen 3.7 Plus",
        descriptionKey: "modelDescriptions.balancedQualityCost",
        supportsPdf: true,
        pdfMode: "image",
      },
      {
        id: "qwen3.8-flash",
        name: "Qwen 3.8 Flash",
        descriptionKey: "modelDescriptions.fastBatchParsing",
        supportsPdf: true,
        pdfMode: "image",
      },
    ],
    doubao: [
      {
        id: "doubao-seed-2-1-pro-260628",
        name: "Doubao Seed 2.1 Pro",
        descriptionKey: "modelDescriptions.textAndReasoning",
        supportsPdf: false,
        pdfMode: "none",
        recommended: true,
      },
      {
        id: "doubao-seed-2-0-lite-260215",
        name: "Doubao Seed 2.0 Lite",
        descriptionKey: "modelDescriptions.fastText",
        supportsPdf: false,
        pdfMode: "none",
      },
      {
        id: "doubao-seed-1-6-vision-250815",
        name: "Doubao Seed 1.6 Vision",
        descriptionKey: "modelDescriptions.visionAndResume",
        supportsPdf: true,
        pdfMode: "image",
      },
    ],
    deepseek: [
      {
        id: "deepseek-flash",
        name: "DeepSeek V4.1 Flash",
        descriptionKey: "modelDescriptions.writingAndParsing",
        supportsPdf: true,
        pdfMode: "image",
        recommended: true,
      },
      {
        id: "deepseek-v4-pro",
        name: "DeepSeek V4 Pro",
        descriptionKey: "modelDescriptions.writingAndReasoning",
        supportsPdf: false,
        pdfMode: "none",
      },
    ],
    gemini: [
      {
        id: "gemini-3.8-flash",
        name: "Gemini 3.8 Flash",
        descriptionKey: "modelDescriptions.multimodal",
        supportsPdf: true,
        pdfMode: "native",
        recommended: true,
      },
      {
        id: "gemini-3.1-pro-preview",
        name: "Gemini 3.1 Pro",
        descriptionKey: "modelDescriptions.reasoningAndExtraction",
        supportsPdf: true,
        pdfMode: "native",
      },
      {
        id: "gemini-3.1-flash-lite",
        name: "Gemini 3.1 Flash-Lite",
        descriptionKey: "modelDescriptions.highThroughput",
        supportsPdf: true,
        pdfMode: "native",
      },
    ],
    anthropic: [
      {
        id: "claude-sonnet-5",
        name: "Claude Sonnet 5",
        descriptionKey: "modelDescriptions.balancedQualitySpeed",
        supportsPdf: true,
        pdfMode: "native",
        recommended: true,
      },
      {
        id: "claude-opus-5",
        name: "Claude Opus 5",
        descriptionKey: "modelDescriptions.complexUnderstanding",
        supportsPdf: true,
        pdfMode: "native",
      },
      {
        id: "claude-haiku-4-5-20251001",
        name: "Claude Haiku 4.5",
        descriptionKey: "modelDescriptions.fastEveryday",
        supportsPdf: true,
        pdfMode: "native",
      },
    ],
    orcarouter: [],
  };

export const builtinModelId = (provider: AIProvider, model: string) =>
  `builtin:${provider}:${model}`;

export function protocolSupportsNativePdf(protocol: AIProtocol): boolean {
  return protocol === "gemini" || protocol === "anthropic" || protocol === "responses";
}

export function inferPdfModeForProtocol(
  protocol: AIProtocol,
  supportsPdf: boolean,
  supportsNativePdf?: boolean,
): PdfSupportMode {
  if (!supportsPdf) return "none";
  if (protocolSupportsNativePdf(protocol) && supportsNativePdf !== false) {
    return "native";
  }
  return "image";
}

export function createBuiltinModelProfile(
  provider: AIProvider,
  model: BuiltinAIModel,
  apiKey = "",
): AIModelProfile {
  const preset = AI_PROVIDER_DEFINITIONS[provider];
  const protocol = model.protocol ?? preset.protocol;
  const pdfMode = model.pdfMode ?? inferPdfModeForProtocol(protocol, model.supportsPdf);
  return {
    id: builtinModelId(provider, model.id),
    provider,
    name: model.name,
    apiKey,
    model: model.id,
    baseUrl: preset.baseUrl,
    protocol,
    supportsPdf: pdfMode !== "none",
    pdfMode,
    capabilitySource: "builtin",
  };
}

/** Conservative local model-family check. Unknown custom IDs default to text-only until resolved via catalog. */
export function modelSupportsPdf(provider: AIProvider, model: string): boolean {
  const id = model.trim().toLowerCase();
  if (!id) return false;
  if (provider === "official") return false;
  const builtin = BUILTIN_AI_MODELS[provider].find((item) => item.id === id);
  if (builtin) return builtin.supportsPdf;
  // Explicit text-only / non-vision families must never be marked as PDF-capable.
  if (
    /(?:embedding|rerank|whisper|tts|speech|audio|realtime|moderation|dall-e|imagen|veo-|bge-|e5-|deepseek-chat|deepseek-reasoner|deepseek-r1|deepseek-v3|gpt-3\.5|o1-mini|o1-preview|o3-mini|qwen-turbo|qwen-plus|qwen-max|qwq|coder|math)/i.test(
      id,
    )
  ) {
    return false;
  }
  // DeepSeek routes these retired model names to the current multimodal Flash.
  if (
    provider === "deepseek" &&
    ["deepseek-v4-flash", "deepseek-v4-flash-vision-exp"].includes(id)
  ) {
    return true;
  }
  // OrcaRouter capabilities come from its catalog metadata only.
  if (provider === "orcarouter") return false;
  if (provider === "gemini") return !id.includes("embedding");
  if (provider === "anthropic") {
    return /claude-(?:3|4|5|sonnet-4|opus-4|haiku-4|sonnet-5|opus-5)/.test(id);
  }
  if (provider === "qwen") {
    return /(?:qwen.*(?:vl|omni)|(?:vl|omni).*qwen)/.test(id);
  }
  if (provider === "openai") {
    return /(?:gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|(?:^|[-_./])o[134](?:[-_.]|$)|claude-(?:3|4|5)|gemini-(?:1\.5|2|3)|qwen.*(?:vl|omni)|glm-4(?:\.[56])?v|kimi-vl|step-1[vo]|pixtral|internvl|minicpm-v|llama-4-(?:scout|maverick)|vision|\bvl\b|multimodal)/.test(
      id,
    );
  }
  if (provider === "doubao") {
    return /vision|\bvl\b|doubao.*seed-1[.-][68]/.test(id);
  }
  return /vision|\bvl\b|multimodal/.test(id);
}

/**
 * Returns the effective PDF parsing mode for a stored model profile.
 * Catalog-verified capabilities (official, orcarouter, provider-catalog, public-catalog)
 * are preserved instead of being overwritten by the narrow local fallback.
 */
export function getModelPdfMode(model: AIModelProfile): PdfSupportMode {
  if (model.provider === "official") {
    if (model.pdfMode) return model.pdfMode;
    return model.supportsPdf ? "image" : "none";
  }
  if (model.provider === "orcarouter") {
    if (!model.supportsPdf) return "none";
    return model.pdfMode && model.pdfMode !== "none" ? model.pdfMode : "image";
  }
  if (
    model.capabilitySource === "provider-catalog" ||
    model.capabilitySource === "public-catalog"
  ) {
    if (!model.supportsPdf || model.pdfMode === "none") return "none";
    if (model.pdfMode === "native" && protocolSupportsNativePdf(model.protocol)) {
      return "native";
    }
    return "image";
  }

  const supported = modelSupportsPdf(model.provider, model.model);
  if (!supported) return "none";
  if (model.pdfMode === "native" && protocolSupportsNativePdf(model.protocol)) {
    return "native";
  }
  if (model.pdfMode === "image") return "image";
  return inferPdfModeForProtocol(model.protocol, true);
}

export function canModelParsePdf(model: AIModelProfile): boolean {
  return getModelPdfMode(model) !== "none";
}

export function createModelProfile(
  provider: AIProvider,
  id: string,
): AIModelProfile {
  const preset = AI_PROVIDER_DEFINITIONS[provider];
  const supportsPdf = modelSupportsPdf(provider, preset.defaultModel);
  const pdfMode = inferPdfModeForProtocol(preset.protocol, supportsPdf);
  return {
    id,
    provider,
    name: "",
    apiKey: "",
    model: preset.defaultModel,
    baseUrl: preset.baseUrl,
    protocol: preset.protocol,
    supportsPdf,
    pdfMode,
  };
}

export function isValidBaseUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return (
      ["https:", "http:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function isModelConfigured(
  connection: AIConnection | null | undefined,
): connection is AIConnection {
  if (!connection) return false;
  if (connection.provider === "official") {
    return !!connection.model.trim();
  }
  return (
    !!connection.apiKey.trim() &&
    !!connection.model.trim() &&
    isValidBaseUrl(connection.baseUrl) &&
    AI_PROVIDER_DEFINITIONS[connection.provider].protocols.includes(
      connection.protocol,
    )
  );
}

export function getTaskModel(
  state: AISettingsData,
  task: "text" | "pdf",
): AIModelProfile | null {
  const id = task === "text" ? state.textModelId : state.pdfModelId;
  const profile = state.models.find((item) => item.id === id);
  if (!profile || profile.needsReauth) return null;
  return task !== "pdf" || canModelParsePdf(profile) ? profile : null;
}

export function toAIConnection(profile: AIConnection): AIConnection {
  if (profile.provider === "official") {
    return {
      provider: "official",
      protocol: profile.protocol,
      apiKey: "",
      model: profile.model.trim(),
      baseUrl: "",
    };
  }
  return {
    provider: profile.provider,
    protocol: profile.protocol,
    apiKey: profile.apiKey.trim(),
    model: profile.model.trim(),
    baseUrl: profile.baseUrl.trim().replace(/\/+$/, ""),
  };
}

export const modelDisplayName = (model: AIModelProfile) =>
  model.name.trim() ||
  model.model ||
  AI_PROVIDER_DEFINITIONS[model.provider].name;

export const providerAuthMethods = (
  provider: AIProvider,
): readonly AIAuthMethod[] =>
  AI_PROVIDER_DEFINITIONS[provider].authMethods ?? ["api-key"];

export const supportsAuthMethod = (
  provider: AIProvider,
  method: AIAuthMethod,
) => providerAuthMethods(provider).includes(method);

/** Both OrcaRouter entries share one credential and one inference adapter. */
export const profileAuthMethod = (
  profile: Pick<AIModelProfile, "provider" | "authMethod">,
): AIAuthMethod => {
  const method = profile.authMethod ?? "api-key";
  return supportsAuthMethod(profile.provider, method) ? method : "api-key";
};

/** Any separately displayed entry of the same provider owns the same credential. */
export const sharesCredential = (
  a: Pick<AIModelProfile, "provider">,
  b: Pick<AIModelProfile, "provider">,
) => a.provider === b.provider;
