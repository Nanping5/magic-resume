import {
  AI_PROVIDERS,
  AI_PROVIDER_DEFINITIONS,
  BUILTIN_AI_MODELS,
  protocolSupportsNativePdf,
  type AIProtocol,
  type AIProvider,
  type ModelCapabilitySource,
  type PdfSupportMode,
} from "../../config/ai-models";
import { readLimitedJson } from "./ai-request";
import { asRecord, fetchAIProvider } from "./ai-provider";
import { ResumeImportError } from "../resume-import-schema";

export interface ModelCapabilityResult {
  model: string;
  supportsPdf: boolean;
  pdfMode: PdfSupportMode;
  supportsImages: boolean;
  supportsNativePdf: boolean;
  source: ModelCapabilitySource;
}

export interface ProviderCapabilityHint {
  inputModalities?: string[];
  supportsImages?: boolean;
  supportsFiles?: boolean;
}

interface CatalogCapabilityEntry {
  id: string;
  supportsImages: boolean;
  supportsNativePdf: boolean;
}

const DEFAULT_PUBLIC_CATALOG_URL = "https://openrouter.ai/api/v1/models";
const CATALOG_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const CATALOG_FAILURE_BACKOFF_MS = 60 * 1000; // 60 seconds backoff on failure
const CATALOG_FETCH_TIMEOUT_MS = 5_000;
const MAX_CATALOG_BYTES = 10 * 1024 * 1024; // 10 MB cap to accommodate growing public catalogs

/**
 * Curated offline capability index of well-known public models (including explicit
 * text-only entries) so capability resolution remains accurate even offline or
 * behind restricted egress.
 */
const CURATED_PUBLIC_MODELS: Readonly<
  Record<string, { supportsImages: boolean; supportsNativePdf: boolean }>
> = {
  // OpenAI multimodal & native PDF models
  "gpt-4o": { supportsImages: true, supportsNativePdf: true },
  "gpt-4o-mini": { supportsImages: true, supportsNativePdf: true },
  "gpt-4.1": { supportsImages: true, supportsNativePdf: true },
  "gpt-4.1-mini": { supportsImages: true, supportsNativePdf: true },
  "gpt-4.1-nano": { supportsImages: true, supportsNativePdf: true },
  "gpt-4.5-preview": { supportsImages: true, supportsNativePdf: true },
  "gpt-4-turbo": { supportsImages: true, supportsNativePdf: false },
  "gpt-5": { supportsImages: true, supportsNativePdf: true },
  "gpt-5-mini": { supportsImages: true, supportsNativePdf: true },
  "gpt-5-nano": { supportsImages: true, supportsNativePdf: true },
  "gpt-5.1": { supportsImages: true, supportsNativePdf: true },
  "gpt-5.2": { supportsImages: true, supportsNativePdf: true },
  "o1": { supportsImages: true, supportsNativePdf: true },
  "o3": { supportsImages: true, supportsNativePdf: true },
  "o4-mini": { supportsImages: true, supportsNativePdf: true },
  // OpenAI text-only models (explicit negative)
  "o1-mini": { supportsImages: false, supportsNativePdf: false },
  "o1-preview": { supportsImages: false, supportsNativePdf: false },
  "o3-mini": { supportsImages: false, supportsNativePdf: false },
  "gpt-3.5-turbo": { supportsImages: false, supportsNativePdf: false },

  // Anthropic Claude models
  "claude-3-opus": { supportsImages: true, supportsNativePdf: false },
  "claude-3-sonnet": { supportsImages: true, supportsNativePdf: false },
  "claude-3-haiku": { supportsImages: true, supportsNativePdf: false },
  "claude-3.5-sonnet": { supportsImages: true, supportsNativePdf: true },
  "claude-3-5-sonnet": { supportsImages: true, supportsNativePdf: true },
  "claude-3.5-haiku": { supportsImages: true, supportsNativePdf: true },
  "claude-3-5-haiku": { supportsImages: true, supportsNativePdf: true },
  "claude-3.7-sonnet": { supportsImages: true, supportsNativePdf: true },
  "claude-3-7-sonnet": { supportsImages: true, supportsNativePdf: true },
  "claude-sonnet-4": { supportsImages: true, supportsNativePdf: true },
  "claude-opus-4": { supportsImages: true, supportsNativePdf: true },
  "claude-haiku-4": { supportsImages: true, supportsNativePdf: true },
  "claude-haiku-4.5": { supportsImages: true, supportsNativePdf: true },
  "claude-haiku-4-5": { supportsImages: true, supportsNativePdf: true },
  "claude-sonnet-4.5": { supportsImages: true, supportsNativePdf: true },
  "claude-sonnet-4-5": { supportsImages: true, supportsNativePdf: true },
  "claude-opus-4.5": { supportsImages: true, supportsNativePdf: true },
  "claude-opus-4-5": { supportsImages: true, supportsNativePdf: true },
  "claude-sonnet-5": { supportsImages: true, supportsNativePdf: true },
  "claude-opus-5": { supportsImages: true, supportsNativePdf: true },

  // Google Gemini models
  "gemini-1.5-pro": { supportsImages: true, supportsNativePdf: true },
  "gemini-1.5-flash": { supportsImages: true, supportsNativePdf: true },
  "gemini-2.0-flash": { supportsImages: true, supportsNativePdf: true },
  "gemini-2.0-flash-lite": { supportsImages: true, supportsNativePdf: true },
  "gemini-2.5-pro": { supportsImages: true, supportsNativePdf: true },
  "gemini-2.5-flash": { supportsImages: true, supportsNativePdf: true },
  "gemini-2.5-flash-lite": { supportsImages: true, supportsNativePdf: true },
  "gemini-3-flash": { supportsImages: true, supportsNativePdf: true },
  "gemini-3-pro": { supportsImages: true, supportsNativePdf: true },
  "gemini-3.1-pro": { supportsImages: true, supportsNativePdf: true },
  "gemini-3.1-flash-lite": { supportsImages: true, supportsNativePdf: true },
  "gemini-3.8-flash": { supportsImages: true, supportsNativePdf: true },
  "gemini-flash-latest": { supportsImages: true, supportsNativePdf: true },
  "gemini-pro-latest": { supportsImages: true, supportsNativePdf: true },

  // Qwen VL / Omni vs text-only Qwen
  "qwen-vl-max": { supportsImages: true, supportsNativePdf: false },
  "qwen-vl-plus": { supportsImages: true, supportsNativePdf: false },
  "qwen2-vl-7b-instruct": { supportsImages: true, supportsNativePdf: false },
  "qwen2-vl-72b-instruct": { supportsImages: true, supportsNativePdf: false },
  "qwen2.5-vl-7b-instruct": { supportsImages: true, supportsNativePdf: false },
  "qwen2.5-vl-32b-instruct": { supportsImages: true, supportsNativePdf: false },
  "qwen2.5-vl-72b-instruct": { supportsImages: true, supportsNativePdf: false },
  "qwen3-vl-plus": { supportsImages: true, supportsNativePdf: false },
  "qwen3-vl-flash": { supportsImages: true, supportsNativePdf: false },
  "qwen-omni-turbo": { supportsImages: true, supportsNativePdf: false },
  "qwen2.5-omni-7b": { supportsImages: true, supportsNativePdf: false },
  "qwen-turbo": { supportsImages: false, supportsNativePdf: false },
  "qwen-plus": { supportsImages: false, supportsNativePdf: false },
  "qwen-max": { supportsImages: false, supportsNativePdf: false },
  "qwen3-max": { supportsImages: false, supportsNativePdf: false },
  "qwen2.5-72b-instruct": { supportsImages: false, supportsNativePdf: false },
  "qwq-32b": { supportsImages: false, supportsNativePdf: false },

  // DeepSeek
  "deepseek-chat": { supportsImages: false, supportsNativePdf: false },
  "deepseek-reasoner": { supportsImages: false, supportsNativePdf: false },
  "deepseek-r1": { supportsImages: false, supportsNativePdf: false },
  "deepseek-v3": { supportsImages: false, supportsNativePdf: false },
  "deepseek-v3.1": { supportsImages: false, supportsNativePdf: false },
  "deepseek-v4-pro": { supportsImages: false, supportsNativePdf: false },
  "deepseek-flash": { supportsImages: true, supportsNativePdf: false },
  "deepseek-v4-flash": { supportsImages: true, supportsNativePdf: false },

  // Zhipu GLM, Moonshot Kimi, Mistral Pixtral, Meta Llama 4, StepFun, Doubao
  "glm-4v": { supportsImages: true, supportsNativePdf: false },
  "glm-4v-plus": { supportsImages: true, supportsNativePdf: false },
  "glm-4v-flash": { supportsImages: true, supportsNativePdf: false },
  "glm-4.5v": { supportsImages: true, supportsNativePdf: false },
  "glm-4.6v": { supportsImages: true, supportsNativePdf: false },
  "glm-4-plus": { supportsImages: false, supportsNativePdf: false },
  "kimi-vl-a3b-instruct": { supportsImages: true, supportsNativePdf: false },
  "kimi-k2": { supportsImages: false, supportsNativePdf: false },
  "pixtral-12b": { supportsImages: true, supportsNativePdf: false },
  "pixtral-large": { supportsImages: true, supportsNativePdf: false },
  "mistral-small-3.1-24b-instruct": { supportsImages: true, supportsNativePdf: false },
  "llama-4-scout": { supportsImages: true, supportsNativePdf: false },
  "llama-4-maverick": { supportsImages: true, supportsNativePdf: false },
  "llama-3.3-70b-instruct": { supportsImages: false, supportsNativePdf: false },
  "step-1v-8k": { supportsImages: true, supportsNativePdf: false },
  "step-1v-32k": { supportsImages: true, supportsNativePdf: false },
  "step-1o-vision-32k": { supportsImages: true, supportsNativePdf: false },
};

interface PublicCatalogCache {
  expiresAt: number;
  byExactId: Map<string, CatalogCapabilityEntry>;
  byBareId: Map<string, CatalogCapabilityEntry>;
}

let publicCatalogCache: PublicCatalogCache | null = null;
let inFlightCatalogLoad: Promise<PublicCatalogCache | null> | null = null;
let catalogFailureUntil = 0;

/** Normalizes vendor prefixes, gateway tiers, tags, and date suffixes for reliable catalog lookup. */
export function normalizeModelIdentifier(raw: string): {
  exact: string;
  bare: string;
  strippedDate: string;
} {
  const exact = raw.trim().toLowerCase();
  // Strip common gateway prefixes like "models/", "Pro/", "Free/", "openai/", "anthropic/", "google/", etc.
  const withoutTag = exact.replace(/:(?:free|beta|extended|nitro|floor|latest)$/i, "");
  const parts = withoutTag.split("/").filter(Boolean);
  const bare = parts.length > 0 ? parts[parts.length - 1] : withoutTag;
  const strippedDate = bare
    .replace(/-(?:20\d{2}-?\d{2}-?\d{2}|20\d{2}\d{2}\d{2}|preview(?:-\d{2}-\d{2})?|latest|exp(?:-\d{4})?)$/i, "")
    .replace(/-v\d+:\d+$/i, "");

  return { exact, bare, strippedDate };
}

function buildCatalogIndexes(entries: CatalogCapabilityEntry[]) {
  const byExactId = new Map<string, CatalogCapabilityEntry>();
  const byBareId = new Map<string, CatalogCapabilityEntry>();

  for (const entry of entries) {
    const norm = normalizeModelIdentifier(entry.id);
    if (norm.exact) byExactId.set(norm.exact, entry);
    if (norm.bare && !byBareId.has(norm.bare)) {
      byBareId.set(norm.bare, entry);
    }
    if (norm.strippedDate && !byBareId.has(norm.strippedDate)) {
      byBareId.set(norm.strippedDate, entry);
    }
  }

  return { byExactId, byBareId };
}

async function readBoundedJson(response: Response): Promise<unknown> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let body = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_CATALOG_BYTES) {
        console.warn("[model-capabilities] Public catalog exceeded size cap; falling back to curated/heuristic catalog.");
        await reader.cancel().catch(() => {});
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
    return JSON.parse(body);
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

async function loadPublicCatalog(
  fetcher: typeof fetch = fetch,
  allowLiveCatalog = true,
): Promise<PublicCatalogCache | null> {
  if (!allowLiveCatalog || process.env.MODEL_CAPABILITY_CATALOG_DISABLED === "true") {
    return null;
  }
  const now = Date.now();
  if (publicCatalogCache && publicCatalogCache.expiresAt > now) {
    return publicCatalogCache;
  }
  if (now < catalogFailureUntil) {
    return null;
  }
  if (inFlightCatalogLoad) {
    return inFlightCatalogLoad;
  }

  const catalogUrl =
    process.env.MODEL_CAPABILITY_CATALOG_URL?.trim() || DEFAULT_PUBLIC_CATALOG_URL;

  let task: Promise<PublicCatalogCache | null> | null = null;
  task = (async () => {
    try {
      const response = await fetchAIProvider(
        "openai",
        catalogUrl,
        {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(CATALOG_FETCH_TIMEOUT_MS),
        },
        fetcher,
      );
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        console.warn(`[model-capabilities] Public catalog HTTP ${response.status}; falling back to curated/heuristic catalog.`);
        catalogFailureUntil = Date.now() + CATALOG_FAILURE_BACKOFF_MS;
        return null;
      }

      const payload = asRecord(await readBoundedJson(response));
      if (!Array.isArray(payload.data)) {
        catalogFailureUntil = Date.now() + CATALOG_FAILURE_BACKOFF_MS;
        return null;
      }

      const entries: CatalogCapabilityEntry[] = [];
      for (const raw of payload.data) {
        const item = asRecord(raw);
        const id = typeof item.id === "string" ? item.id.trim() : "";
        if (!id) continue;
        const arch = asRecord(item.architecture);
        const modalities = Array.isArray(arch.input_modalities)
          ? arch.input_modalities
              .filter((m): m is string => typeof m === "string")
              .map((m) => m.toLowerCase())
          : Array.isArray(item.input_modalities)
            ? item.input_modalities
                .filter((m): m is string => typeof m === "string")
                .map((m) => m.toLowerCase())
            : [];
        if (modalities.length === 0) continue;

        entries.push({
          id,
          supportsImages: modalities.includes("image"),
          supportsNativePdf: modalities.includes("file") || modalities.includes("pdf"),
        });
      }

      if (entries.length === 0) {
        catalogFailureUntil = Date.now() + CATALOG_FAILURE_BACKOFF_MS;
        return null;
      }
      const indexes = buildCatalogIndexes(entries);
      catalogFailureUntil = 0;
      publicCatalogCache = {
        expiresAt: Date.now() + CATALOG_CACHE_TTL_MS,
        ...indexes,
      };
      return publicCatalogCache;
    } catch {
      catalogFailureUntil = Date.now() + CATALOG_FAILURE_BACKOFF_MS;
      return null;
    } finally {
      if (inFlightCatalogLoad === task) {
        inFlightCatalogLoad = null;
      }
    }
  })();

  inFlightCatalogLoad = task;
  return task;
}

function toEffectivePdfMode(
  protocol: AIProtocol,
  supportsImages: boolean,
  supportsNativePdf: boolean,
): PdfSupportMode {
  if (supportsNativePdf && protocolSupportsNativePdf(protocol)) {
    return "native";
  }
  if (supportsImages) {
    return "image";
  }
  return "none";
}

function lookupCuratedModel(key: string): {
  supportsImages: boolean;
  supportsNativePdf: boolean;
} | undefined {
  return key && Object.hasOwn(CURATED_PUBLIC_MODELS, key)
    ? CURATED_PUBLIC_MODELS[key]
    : undefined;
}

function matchCuratedCatalog(model: string): {
  supportsImages: boolean;
  supportsNativePdf: boolean;
} | null {
  const { exact, bare, strippedDate } = normalizeModelIdentifier(model);
  return (
    lookupCuratedModel(exact) ??
    lookupCuratedModel(bare) ??
    lookupCuratedModel(strippedDate) ??
    null
  );
}

/**
 * Conservative heuristic fallback when neither provider metadata nor public catalogs matched.
 * Returns null when capability cannot be reliably inferred so callers keep a safe default ("none").
 */
function matchConservativeHeuristic(
  provider: AIProvider,
  model: string,
): { supportsImages: boolean; supportsNativePdf: boolean } | null {
  const { bare } = normalizeModelIdentifier(model);
  if (!bare) return null;

  // Explicit negative patterns: text-only, reasoning-only, embedding, audio, image/video-gen
  if (
    /(?:embedding|embed|rerank|whisper|tts|speech|audio|realtime|moderation|dall-e|imagen|veo-|bge-|e5-|deepseek-chat|deepseek-reasoner|deepseek-r1|deepseek-v3|gpt-3\.5|o1-mini|o1-preview|o3-mini|qwen-turbo|qwen-plus|qwen-max|qwq|coder|math)/i.test(
      bare,
    )
  ) {
    return { supportsImages: false, supportsNativePdf: false };
  }

  // Known native PDF + vision families
  if (
    /^gemini-(?:1\.5|2|3|flash|pro)/.test(bare) ||
    /^claude-(?:3[.-][57]|4|5|sonnet-[45]|opus-[45]|haiku-4)/.test(bare) ||
    /^(?:gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|o[134](?:-|$))/.test(bare)
  ) {
    return { supportsImages: true, supportsNativePdf: true };
  }

  // Known vision-only (image-based PDF) families
  if (
    /(?:^claude-3(?:-(?:opus|sonnet|haiku))|qwen.*(?:vl|omni)|(?:vl|omni).*qwen|glm-4(?:\.[56])?v|doubao.*(?:vision|seed-1[.-][68])|deepseek.*flash|kimi-vl|step-1[vo]|pixtral|internvl|minicpm-v|llama-4-(?:scout|maverick)|\bvision\b|[-_]vl(?:[-_.]|$)|multimodal)/i.test(
      bare,
    )
  ) {
    return { supportsImages: true, supportsNativePdf: false };
  }

  // Provider-specific Gemini non-embedding models
  if (provider === "gemini" && bare.startsWith("gemini-")) {
    return { supportsImages: true, supportsNativePdf: true };
  }

  return null;
}

export async function resolveModelCapability(input: {
  provider: AIProvider;
  protocol?: AIProtocol;
  model: string;
  providerHint?: ProviderCapabilityHint;
  fetcher?: typeof fetch;
  allowLiveCatalog?: boolean;
}): Promise<ModelCapabilityResult> {
  const model = input.model.trim();
  const preset = AI_PROVIDER_DEFINITIONS[input.provider];
  const protocol = input.protocol ?? preset.protocol;

  if (!model) {
    return {
      model,
      supportsPdf: false,
      pdfMode: "none",
      supportsImages: false,
      supportsNativePdf: false,
      source: "unknown",
    };
  }

  // 1. Built-in model catalog
  const builtin = BUILTIN_AI_MODELS[input.provider].find(
    (item) => item.id.toLowerCase() === model.toLowerCase(),
  );
  if (builtin) {
    const resolvedProtocol = builtin.protocol ?? protocol;
    const pdfMode =
      builtin.pdfMode ??
      (builtin.supportsPdf
        ? protocolSupportsNativePdf(resolvedProtocol)
          ? "native"
          : "image"
        : "none");
    return {
      model,
      supportsPdf: pdfMode !== "none",
      pdfMode,
      supportsImages: builtin.supportsPdf,
      supportsNativePdf: pdfMode === "native",
      source: "builtin",
    };
  }

  // 2. Provider-declared capability metadata from /models response
  const hint = input.providerHint;
  if (hint) {
    const modalities = (hint.inputModalities ?? []).map((m) => m.toLowerCase());
    const hasModalities = modalities.length > 0;
    const hasExplicitBooleans =
      typeof hint.supportsImages === "boolean" || typeof hint.supportsFiles === "boolean";

    if (hasModalities || hasExplicitBooleans) {
      const supportsImages =
        hint.supportsImages ?? modalities.includes("image");
      const supportsNativePdf =
        hint.supportsFiles ??
        (modalities.includes("file") || modalities.includes("pdf"));
      const pdfMode = toEffectivePdfMode(protocol, supportsImages, supportsNativePdf);
      return {
        model,
        supportsPdf: pdfMode !== "none",
        pdfMode,
        supportsImages,
        supportsNativePdf,
        source: "provider-catalog",
      };
    }
  }

  // 3. Live public catalog lookup (OpenRouter public /v1/models)
  const catalog = await loadPublicCatalog(
    input.fetcher,
    input.allowLiveCatalog ?? true,
  );
  if (catalog) {
    const { exact, bare, strippedDate } = normalizeModelIdentifier(model);
    const match =
      catalog.byExactId.get(exact) ??
      catalog.byBareId.get(bare) ??
      catalog.byBareId.get(strippedDate);
    if (match) {
      const pdfMode = toEffectivePdfMode(
        protocol,
        match.supportsImages,
        match.supportsNativePdf,
      );
      return {
        model,
        supportsPdf: pdfMode !== "none",
        pdfMode,
        supportsImages: match.supportsImages,
        supportsNativePdf: match.supportsNativePdf,
        source: "public-catalog",
      };
    }
  }

  // 4. Curated offline public catalog
  const curated = matchCuratedCatalog(model);
  if (curated) {
    const pdfMode = toEffectivePdfMode(
      protocol,
      curated.supportsImages,
      curated.supportsNativePdf,
    );
    return {
      model,
      supportsPdf: pdfMode !== "none",
      pdfMode,
      supportsImages: curated.supportsImages,
      supportsNativePdf: curated.supportsNativePdf,
      source: "public-catalog",
    };
  }

  // 5. Conservative name-pattern fallback
  const heuristic = matchConservativeHeuristic(input.provider, model);
  if (heuristic) {
    const pdfMode = toEffectivePdfMode(
      protocol,
      heuristic.supportsImages,
      heuristic.supportsNativePdf,
    );
    return {
      model,
      supportsPdf: pdfMode !== "none",
      pdfMode,
      supportsImages: heuristic.supportsImages,
      supportsNativePdf: heuristic.supportsNativePdf,
      source: "heuristic",
    };
  }

  // 6. Safe default: unknown models never falsely claim PDF support
  return {
    model,
    supportsPdf: false,
    pdfMode: "none",
    supportsImages: false,
    supportsNativePdf: false,
    source: "unknown",
  };
}

export function resetPublicCatalogCacheForTesting(): void {
  publicCatalogCache = null;
  inFlightCatalogLoad = null;
  catalogFailureUntil = 0;
}

export async function handleModelCapabilitiesRequest(
  request: Request,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  try {
    const body = asRecord(await readLimitedJson(request, 64 * 1024));
    const provider = AI_PROVIDERS.find((item) => item === body.provider);
    if (!provider) throw new ResumeImportError("invalidProvider", 400);

    const model = typeof body.model === "string" ? body.model.trim() : "";
    if (!model || model.length > 256) {
      throw new ResumeImportError("invalidRequest", 400);
    }

    const preset = AI_PROVIDER_DEFINITIONS[provider];
    const requestedProtocol =
      typeof body.protocol === "string" ? body.protocol.trim() : "";
    const protocol = preset.protocols.includes(requestedProtocol as AIProtocol)
      ? (requestedProtocol as AIProtocol)
      : preset.protocol;

    const capability = await resolveModelCapability({
      provider,
      protocol,
      model,
      fetcher,
    });

    return Response.json(capability, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const known = error instanceof ResumeImportError;
    return Response.json(
      { code: known ? error.code : "invalidRequest" },
      { status: known ? error.status : 400 },
    );
  }
}
