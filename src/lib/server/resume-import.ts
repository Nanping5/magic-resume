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
  checkOfficialAIQuotaAvailable,
  estimateInputTokens,
  extractInputTokenUsage,
  recordOfficialAIUsage,
  releaseMinerUQuotaReservation,
  releaseOfficialAIQuotaReservation,
  reserveMinerUQuota,
} from "./ai-quota";
import { consumeRateLimit, getRateLimitPolicies } from "./rate-limit";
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
    if (typeof image !== "string") throw new ResumeImportError("invalidImages");
    const match = DATA_URL_IMAGE_SPLIT.exec(image);
    if (!match) throw new ResumeImportError("invalidImages");
    // Verify image binary magic bytes to reject spoofed non-image payloads
    const header = Buffer.from(match[2].slice(0, 24), "base64");
    const mime = match[1];
    const validMagic =
      (mime === "png" &&
        header.length >= 8 &&
        header[0] === 0x89 &&
        header[1] === 0x50 &&
        header[2] === 0x4e &&
        header[3] === 0x47) ||
      (mime === "jpeg" &&
        header.length >= 3 &&
        header[0] === 0xff &&
        header[1] === 0xd8 &&
        header[2] === 0xff) ||
      (mime === "webp" &&
        header.length >= 12 &&
        header[0] === 0x52 &&
        header[1] === 0x49 &&
        header[2] === 0x46 &&
        header[3] === 0x46 &&
        header[8] === 0x57 &&
        header[9] === 0x45 &&
        header[10] === 0x42 &&
        header[11] === 0x50);
    if (!validMagic) throw new ResumeImportError("invalidImages");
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
  let outputText = "";
  try {
    payloadJson = await readBoundedResponseJson(response);
    outputText = readAIOutput(connection.protocol, payloadJson);
    return parseJsonPayload(outputText);
  } catch (error) {
    if (error instanceof ResumeImportError) throw error;
    if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) throw error;
    throw new ResumeImportError("invalidOutput", 502);
  } finally {
    if (isOfficial && authUserId) {
      usageSettled = true;
      const fallbackOutputEstimate = outputText ? Math.ceil(outputText.length / 2) : 0;
      recordOfficialAIUsage(
        authUserId,
        extractInputTokenUsage(
          connection.protocol,
          payloadJson,
          estimatedTokens,
          fallbackOutputEstimate
        ),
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

    // Pre-check Official AI quota BEFORE touching shared MinerU quota so
    // exhausted Official AI accounts can never burn MinerU credits.
    if (isOfficial && authUserId) {
      checkOfficialAIQuotaAvailable(authUserId, 1);
    }

    const canUseMinerU =
      Boolean(mineruFiles) &&
      mineruConfig.enabled &&
      (isOfficial || mineruConfig.allowByok === true);

    // Primary path: MinerU document/image OCR -> fast text-only LLM structuring.
    if (canUseMinerU && mineruFiles) {
      let mineruQuotaDate: string | null = null;
      let mineruAllowed = true;

      if (authUserId) {
        const rateCheck = consumeRateLimit(authUserId, getRateLimitPolicies().mineru);
        if (!rateCheck.allowed) {
          mineruAllowed = false;
          mineruFallbackReason = "rate_limited";
        } else {
          const quotaCheck = reserveMinerUQuota(authUserId, mineruFiles.length);
          if (!quotaCheck.allowed) {
            mineruAllowed = false;
            mineruFallbackReason = "quota_exceeded";
          } else {
            mineruQuotaDate = quotaCheck.dateUtc;
          }
        }
      }

      if (mineruAllowed) {
        let mineruResult: Awaited<ReturnType<typeof extractMarkdownWithMinerU>> | null = null;

        // Stage 1: MinerU OCR extraction (failures fall back cleanly to legacy pipeline)
        try {
          mineruResult = await extractMarkdownWithMinerU(mineruFiles, {
            config: mineruConfig,
            fetcher: options?.mineruFetcher ?? fetcher,
            signal: request.signal,
          });
        } catch (error) {
          if (
            authUserId &&
            mineruQuotaDate &&
            error instanceof MinerUError &&
            ["disabled", "invalid_config", "auth_failed"].includes(error.reason)
          ) {
            releaseMinerUQuotaReservation(authUserId, mineruFiles.length, mineruQuotaDate);
          }
          if (request.signal.aborted) {
            throw error;
          }
          mineruFallbackReason =
            error instanceof MinerUError ? error.reason : "unexpected_error";
          console.warn("[resume-import] MinerU failed; falling back to legacy pipeline", {
            format: input.format,
            reason: mineruFallbackReason,
            ...(error instanceof MinerUError && error.details ? error.details : {}),
          });
        }

        // Stage 2: Fast text-only LLM structuring (separate catch so Stage 2 timeouts/network
        // errors propagate directly instead of triggering a second heavy fallback call)
        if (mineruResult) {
          try {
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
            if (request.signal.aborted) {
              throw error;
            }
            if (
              error instanceof ResumeImportError &&
              (error.code === "emptyOutput" || error.code === "invalidOutput")
            ) {
              mineruFallbackReason = `llm_${error.code}`;
              console.warn("[resume-import] MinerU failed; falling back to legacy pipeline", {
                format: input.format,
                reason: mineruFallbackReason,
              });
            } else {
              throw error;
            }
          }
        }
      }
    } else if (
      input.format === "pdf" &&
      input.pdfFile &&
      input.preferMineru &&
      (!mineruConfig.enabled || (!isOfficial && mineruConfig.allowByok !== true))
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
