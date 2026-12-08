import { readLimitedJson } from "./ai-request";
import { combineAbortSignals } from "../abort-signal";
import {
  ALL_AI_PROVIDERS,
  protocolSupportsNativePdf,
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
import { authenticateRequest } from "./auth";
export { readAIOutput as readVisionOutput } from "./ai-provider";

type ImportInput = PdfImportConnection & (
  { format: "pdf"; images: string[]; pdfFile?: undefined; test: boolean } |
  { format: "image"; images: string[]; pdfFile?: undefined; test: false } |
  {
    format: "pdf";
    images?: undefined;
    pdfFile: { data: string; mimeType: "application/pdf"; fileName: string };
    test: false;
  } |
  { format: "markdown"; markdown: string; test: false }
);

const PDF_DATA_URL_PATTERN = /^data:(?:application\/(?:pdf|octet-stream))?;base64,/i;
const PDF_BASE64_MAGIC = "JVBERi0"; // "%PDF-" in base64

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
  const connection = validateAIConnection(
    { ...body, provider, model: body.model ?? preset?.model },
    isMarkdown
      ? undefined
      : {
          requirePdf: true,
          requireNativePdf: hasNativePdfData && !isImage,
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
    return { ...connection, format: "image", images, test: false };
  }
  if (body.format !== undefined && body.format !== "pdf") throw new ResumeImportError("invalidRequest");

  // Native PDF document mode (supported by Gemini, Anthropic, and OpenAI Responses protocols)
  if (hasNativePdfData) {
    if (body.test || body.images !== undefined) throw new ResumeImportError("invalidRequest");
    if (!protocolSupportsNativePdf(connection.protocol)) {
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
  return { ...connection, format: "pdf", images: body.images, test: body.test === true };
}

function generationInput(input: ImportInput): AIGenerationInput {
  if (input.format === "markdown") return {
    system: MARKDOWN_IMPORT_PROMPT,
    text: JSON.stringify({ format: "markdown", document: input.markdown }),
    json: true,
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

export function buildVisionRequest(input: ImportInput) {
  return buildAIRequest(input, generationInput(input));
}

export async function handleResumeImport(
  request: Request,
  fetcher: typeof fetch = fetch,
  options?: { userId?: string }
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
    const genInput = generationInput(input);
    const estimatedTokens = estimateInputTokens(genInput);
    const quotaStatus =
      isOfficial && authUserId
        ? assertOfficialAIQuota(authUserId, estimatedTokens)
        : null;
    let usageSettled = false;

    let response: Response;
    try {
      response = await fetchAI(input, genInput, combineAbortSignals([
        request.signal,
        AbortSignal.timeout(PDF_IMPORT_TIMEOUT_MS),
      ]), fetcher);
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
    let parsed: unknown;
    try {
      payloadJson = await response.json();
      parsed = parseJsonPayload(readAIOutput(input.protocol, payloadJson));
    } catch (error) {
      if (error instanceof ResumeImportError) throw error;
      if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) throw error;
      throw new ResumeImportError("invalidOutput", 502);
    } finally {
      if (isOfficial && authUserId) {
        usageSettled = true;
        recordOfficialAIUsage(
          authUserId,
          extractInputTokenUsage(input.protocol, payloadJson, estimatedTokens),
          {
            dateUtc: quotaStatus?.dateUtc,
            reservedInputTokens: estimatedTokens,
          }
        );
      }
    }

    if (input.test) {
      const code = asRecord(parsed).code;
      if (typeof code !== "string") throw new ResumeImportError("visionTestFailed", 502);
      return Response.json({ code: code.trim() });
    }
    return Response.json(validateResume(parsed));
  } catch (error) {
    const known = error instanceof ResumeImportError;
    const timedOut = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
    return Response.json({ code: known ? error.code : timedOut ? "timeout" : "networkError" }, {
      status: known ? error.status : timedOut ? 504 : 502,
    });
  }
}
