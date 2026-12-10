import { readBoundedResponseJson, readLimitedJson } from "./ai-request";
import { combineAbortSignals } from "../abort-signal";
import {
  ALL_AI_PROVIDERS,
  protocolSupportsNativePdf,
  type AIConnection,
  type AIProvider,
} from "../../config/ai-models";
import {
  MAX_PDF_IMPORT_PAGES,
  MAX_PDF_REQUEST_BYTES,
  PDF_IMPORT_PRESETS,
  PDF_IMPORT_TIMEOUT_MS,
  type PdfImportConnection,
} from "../../config/pdf-import";
import {
  IMAGE_IMPORT_PROMPT,
  parseJsonPayload,
  ResumeImportError,
  RESUME_IMPORT_PROMPT,
  MARKDOWN_IMPORT_PROMPT,
  validateResume,
  VISION_TEST_PROMPT,
} from "../resume-import-schema";
import { validateImageDataUrlList } from "../image-import";
import { validateMarkdownInput } from "../markdown-import";
import {
  assertOfficialAIQuota,
  estimateInputTokens,
  extractInputTokenUsage,
  recordOfficialAIUsage,
  releaseOfficialAIQuotaReservation,
} from "./ai-quota";
import {
  asRecord,
  buildAIRequest,
  fetchAI,
  isOfficialAIRequest,
  readAIOutput,
  validateAIConnection,
  type AIGenerationInput,
} from "./ai-provider";
import {
  loadOfficialAIConfig,
  OFFICIAL_TEXT_MODEL_SLOT,
  resolveOfficialAIConnection,
} from "./official-ai";
import { authenticateRequest } from "./auth";
import {
  extractMarkdownWithMinerU,
  loadMinerUConfig,
  MinerUError,
  type MinerUConfig,
  type MinerUInputFile,
} from "./mineru";
export { readAIOutput as readVisionOutput } from "./ai-provider";

type ImportInput = PdfImportConnection & (
  {
    format: "pdf";
    images: string[];
    pdfFile?: undefined;
    test: boolean;
    skipMineru?: boolean;
  } |
  {
    format: "image";
    images: string[];
    pdfFile?: undefined;
    test: false;
    skipMineru?: boolean;
  } |
  {
    format: "pdf";
    images?: undefined;
    pdfFile: { data: string; mimeType: "application/pdf"; fileName: string };
    test: false;
    preferMineru?: boolean;
    skipMineru?: boolean;
    canFallbackToNativePdf?: boolean;
  } |
  { format: "markdown"; markdown: string; test: false }
);

const PDF_DATA_URL_PATTERN = /^data:(?:application\/(?:pdf|octet-stream))?;base64,/i;
const PDF_BASE64_MAGIC = "JVBERi0"; // "%PDF-" in base64
const DATA_URL_IMAGE_SPLIT = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

export function validateImportInput(value: unknown): ImportInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ResumeImportError("invalidRequest");
  const body = value as Record<string, unknown>;
  // Preserve the legacy Gemini request format for already-open clients.
  const provider = (body.provider ?? "gemini") as AIProvider;
  if (!ALL_AI_PROVIDERS.includes(provider)) throw new ResumeImportError("invalidProvider");
  const preset = provider === "official" ? undefined : PDF_IMPORT_PRESETS[provider];
  const isMarkdown = body.format === "markdown";
  const isImage = body.format === "image";
  const hasNativePdfData = typeof body.pdfData === "string";
  const preferMineru = body.preferMineru === true;
  const skipMineru = body.skipMineru === true;
  const requireNativePdf = hasNativePdfData && !isImage && !preferMineru;

  const connection = validateAIConnection(
    { ...body, provider, model: body.model ?? preset?.model },
    isMarkdown
      ? undefined
      : {
          requirePdf: true,
          requireNativePdf,
        }
  );
  if (isMarkdown) {
    if (body.test || body.images !== undefined || body.pdfData !== undefined) throw new ResumeImportError("invalidRequest");
    return { ...connection, format: "markdown", markdown: validateMarkdownInput(body.markdown), test: false };
  }
  if (isImage) {
    if (body.test || body.pdfData !== undefined || body.markdown !== undefined) {
      throw new ResumeImportError("invalidRequest");
    }
    const images = validateImageDataUrlList(body.images, MAX_PDF_REQUEST_BYTES);
    return { ...connection, format: "image", images, test: false, skipMineru };
  }
  if (body.format !== undefined && body.format !== "pdf") throw new ResumeImportError("invalidRequest");

  // Raw PDF document mode (used by MinerU primary extraction and/or native PDF protocols)
  if (hasNativePdfData) {
    if (body.test || body.images !== undefined) throw new ResumeImportError("invalidRequest");
    const canFallbackToNativePdf =
      provider === "official"
        ? loadOfficialAIConfig().pdfMode === "native" &&
          protocolSupportsNativePdf(connection.protocol)
        : protocolSupportsNativePdf(connection.protocol);

    if (!preferMineru && !canFallbackToNativePdf) {
      throw new ResumeImportError("invalidRequest");
    }
    const raw = (body.pdfData as string).trim();
    const prefixMatch = PDF_DATA_URL_PATTERN.exec(raw);
    if (!prefixMatch) throw new ResumeImportError("invalidPdf");
    const base64 = raw.slice(prefixMatch[0].length);
    if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new ResumeImportError("invalidPdf");
    if (!base64.startsWith(PDF_BASE64_MAGIC)) throw new ResumeImportError("invalidPdf");
    if (raw.length > MAX_PDF_REQUEST_BYTES) throw new ResumeImportError("requestTooLarge", 413);
    const rawName = typeof body.fileName === "string" ? body.fileName.trim() : "";
    const fileName = rawName ? rawName.slice(0, 128) : "resume.pdf";
    return {
      ...connection,
      format: "pdf",
      pdfFile: { data: base64, mimeType: "application/pdf", fileName },
      test: false,
      preferMineru,
      skipMineru,
      canFallbackToNativePdf,
    };
  }

  if (!Array.isArray(body.images) || !body.images.length) throw new ResumeImportError("invalidImages");
  if (body.images.length > MAX_PDF_IMPORT_PAGES) throw new ResumeImportError("tooManyPages");
  let size = 0;
  for (const image of body.images) {
    if (typeof image !== "string" || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)) throw new ResumeImportError("invalidImages");
    size += image.length;
  }
  if (size > MAX_PDF_REQUEST_BYTES) throw new ResumeImportError("requestTooLarge", 413);
  return { ...connection, format: "pdf", images: body.images, test: body.test === true, skipMineru };
}

function generationInput(input: ImportInput): AIGenerationInput {
  if (input.format === "markdown") return {
    system: MARKDOWN_IMPORT_PROMPT,
    text: JSON.stringify({ format: "markdown", document: input.markdown }),
    json: true,
    disableThinking: true,
    maxTokens: 8192,
  };
  if (input.format === "image") {
    return {
      system: IMAGE_IMPORT_PROMPT,
      text: "Extract this resume from the attached image(s) in order.",
      images: input.images,
      json: true,
      maxTokens: 8192,
    };
  }
  if (input.pdfFile) {
    return {
      system: RESUME_IMPORT_PROMPT,
      text: "Extract this resume from the attached PDF document.",
      pdfFile: input.pdfFile,
      json: true,
      maxTokens: 8192,
    };
  }
  return {
    system: input.test ? VISION_TEST_PROMPT : RESUME_IMPORT_PROMPT,
    text: input.test ? "Read the image." : "Extract this resume. Images are supplied in page order.",
    images: input.images,
    json: true,
    maxTokens: input.test ? 128 : 8192,
  };
}

function markdownGenerationInput(markdown: string): AIGenerationInput {
  return {
    system: MARKDOWN_IMPORT_PROMPT,
    text: JSON.stringify({ format: "markdown", document: markdown }),
    json: true,
    disableThinking: true,
    maxTokens: 8192,
  };
}

function buildMinerUFiles(input: ImportInput): MinerUInputFile[] | null {
  if (input.format === "markdown" || input.test) return null;
  if (input.pdfFile) {
    return [
      {
        name: input.pdfFile.fileName || "resume.pdf",
        data: Buffer.from(input.pdfFile.data, "base64"),
        isOcr: false,
      },
    ];
  }
  if (input.images && input.images.length > 0) {
    const files: MinerUInputFile[] = [];
    for (let i = 0; i < input.images.length; i += 1) {
      const match = DATA_URL_IMAGE_SPLIT.exec(input.images[i].trim());
      if (!match) return null;
      const ext = match[1] === "jpeg" ? "jpg" : match[1];
      files.push({
        name: `resume-${i + 1}.${ext}`,
        data: Buffer.from(match[2], "base64"),
        isOcr: true,
      });
    }
    return files;
  }
  return null;
}

function resolveTextStructuringConnection(
  isOfficial: boolean,
  fallbackConnection: AIConnection
): AIConnection {
  if (!isOfficial) return fallbackConnection;
  try {
    return resolveOfficialAIConnection(OFFICIAL_TEXT_MODEL_SLOT);
  } catch {
    return fallbackConnection;
  }
}

export function buildVisionRequest(input: ImportInput) {
  return buildAIRequest(input, generationInput(input));
}

async function runAIExtraction(params: {
  connection: AIConnection;
  genInput: AIGenerationInput;
  isOfficial: boolean;
  authUserId?: string;
  requestSignal: AbortSignal;
  fetcher: typeof fetch;
}): Promise<unknown> {
  const { connection, genInput, isOfficial, authUserId, requestSignal, fetcher } = params;
  const estimatedTokens = estimateInputTokens(genInput);
  const quotaStatus =
    isOfficial && authUserId
      ? assertOfficialAIQuota(authUserId, estimatedTokens)
      : null;
  let usageSettled = false;

  let response: Response;
  try {
    response = await fetchAI(
      connection,
      genInput,
      combineAbortSignals([
        requestSignal,
        AbortSignal.timeout(PDF_IMPORT_TIMEOUT_MS),
      ]),
      fetcher,
      false,
      isOfficial ? { allowPrivate: true } : undefined
    );
  } catch (error) {
    if (quotaStatus && authUserId && !usageSettled) {
      releaseOfficialAIQuotaReservation(
        authUserId,
        estimatedTokens,
        quotaStatus.dateUtc
      );
    }
    throw error;
  }

  let payloadJson: unknown = undefined;
  try {
    payloadJson = await readBoundedResponseJson(response);
    return parseJsonPayload(readAIOutput(connection.protocol, payloadJson));
  } catch (error) {
    if (error instanceof ResumeImportError) throw error;
    if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) throw error;
    throw new ResumeImportError("invalidOutput", 502);
  } finally {
    if (isOfficial && authUserId) {
      usageSettled = true;
      recordOfficialAIUsage(
        authUserId,
        extractInputTokenUsage(connection.protocol, payloadJson, estimatedTokens),
        {
          dateUtc: quotaStatus?.dateUtc,
          reservedInputTokens: estimatedTokens,
        }
      );
    }
  }
}

export async function handleResumeImport(
  request: Request,
  fetcher: typeof fetch = fetch,
  options?: {
    userId?: string;
    mineruConfig?: MinerUConfig;
    mineruFetcher?: typeof fetch;
  }
) {
  try {
    const rawBody = asRecord(await readLimitedJson(request));
    const isOfficial = isOfficialAIRequest(rawBody);
    let authUserId = options?.userId;
    if (isOfficial && !authUserId) {
      authUserId = authenticateRequest(request)?.user.id;
      if (!authUserId) {
        return Response.json({ code: "unauthorized" }, { status: 401 });
      }
    }

    const input = validateImportInput(rawBody);
    const mineruConfig = options?.mineruConfig ?? loadMinerUConfig();
    const mineruFiles =
      input.format !== "markdown" && !input.test && !input.skipMineru
        ? buildMinerUFiles(input)
        : null;

    let mineruFallbackReason: string | undefined;

    // Primary path: MinerU document/image OCR -> fast text-only LLM structuring.
    if (mineruFiles && mineruConfig.enabled) {
      try {
        const mineruResult = await extractMarkdownWithMinerU(mineruFiles, {
          config: mineruConfig,
          fetcher: options?.mineruFetcher ?? fetcher,
          signal: request.signal,
        });

        const textConnection = resolveTextStructuringConnection(isOfficial, input);
        const structuredRaw = await runAIExtraction({
          connection: textConnection,
          genInput: markdownGenerationInput(mineruResult.markdown),
          isOfficial,
          authUserId,
          requestSignal: request.signal,
          fetcher,
        });

        const validated = validateResume(structuredRaw);
        return Response.json({
          ...validated,
          meta: {
            engine: "mineru" as const,
            fallbackUsed: false,
            mineruElapsedMs: mineruResult.elapsedMs,
          },
        });
      } catch (error) {
        // Propagate client cancellation, auth/quota/rate-limit errors from Stage 2 LLM directly.
        if (request.signal.aborted) {
          throw error;
        }
        if (
          error instanceof ResumeImportError &&
          ![
            "emptyOutput",
            "invalidOutput",
          ].includes(error.code)
        ) {
          throw error;
        }

        mineruFallbackReason =
          error instanceof MinerUError
            ? error.reason
            : error instanceof ResumeImportError
              ? `llm_${error.code}`
              : "unexpected_error";

        console.warn("[resume-import] MinerU failed; falling back to legacy pipeline", {
          format: input.format,
          reason: mineruFallbackReason,
          ...(error instanceof MinerUError && error.details ? error.details : {}),
        });
      }
    } else if (
      input.format === "pdf" &&
      input.pdfFile &&
      input.preferMineru &&
      !mineruConfig.enabled
    ) {
      mineruFallbackReason = "disabled";
    }

    // If raw PDF was sent solely for MinerU on an image-only model, signal client
    // to seamlessly render pages via PDF.js and retry with skipMineru=true.
    if (
      input.format === "pdf" &&
      input.pdfFile &&
      input.canFallbackToNativePdf === false
    ) {
      return Response.json(
        {
          code: "mineruFallbackRequired",
          fallbackReason: mineruFallbackReason ?? "disabled",
        },
        { status: 422 }
      );
    }

    // Fallback / default path: existing direct Markdown / Native PDF / Vision LLM extraction.
    const parsed = await runAIExtraction({
      connection: input,
      genInput: generationInput(input),
      isOfficial,
      authUserId,
      requestSignal: request.signal,
      fetcher,
    });

    if (input.test) {
      const code = asRecord(parsed).code;
      if (typeof code !== "string") throw new ResumeImportError("visionTestFailed", 502);
      return Response.json({ code: code.trim() });
    }

    const validated = validateResume(parsed);
    if (mineruFallbackReason) {
      return Response.json({
        ...validated,
        meta: {
          engine: "legacy" as const,
          fallbackUsed: true,
          fallbackReason: mineruFallbackReason,
        },
      });
    }
    return Response.json(validated);
  } catch (error) {
    const known = error instanceof ResumeImportError;
    const timedOut = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
    return Response.json({ code: known ? error.code : timedOut ? "timeout" : "networkError" }, {
      status: known ? error.status : timedOut ? 504 : 502,
    });
  }
}
