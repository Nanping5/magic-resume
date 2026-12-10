import { fetchAIClient } from "@/lib/ai-client";
import { MAX_PDF_REQUEST_BYTES, PDF_IMPORT_TIMEOUT_MS, type PdfImportConnection } from "@/config/pdf-import";
import { combineAbortSignals } from "@/lib/abort-signal";
import { ResumeImportError } from "@/lib/resume-import-schema";
import type { Translator } from "@/i18n/compat/utils";
import { validateImageDataUrlList } from "./image-import";
import { validateMarkdownInput } from "./markdown-import";

export async function requestPdfImport(
  connection: PdfImportConnection,
  images: string[],
  test = false,
  signal?: AbortSignal,
  options?: { skipMineru?: boolean }
) {
  return requestResumeImport(
    connection,
    { images, test, ...(options?.skipMineru ? { skipMineru: true } : {}) },
    signal
  );
}

export async function requestImageImport(
  connection: PdfImportConnection,
  images: string[],
  signal?: AbortSignal,
  options?: { skipMineru?: boolean }
) {
  const validatedImages = validateImageDataUrlList(images, MAX_PDF_REQUEST_BYTES);
  return requestResumeImport(
    connection,
    {
      format: "image",
      images: validatedImages,
      ...(options?.skipMineru ? { skipMineru: true } : {}),
    },
    signal
  );
}

export function normalizePdfDataUrl(dataUrl: string): string {
  const trimmed = dataUrl.trim();
  if (/^data:(?:application\/octet-stream)?;base64,/i.test(trimmed)) {
    return trimmed.replace(
      /^data:(?:application\/octet-stream)?;base64,/i,
      "data:application/pdf;base64,"
    );
  }
  return trimmed;
}

export function canSendNativePdfRequest(
  connection: PdfImportConnection,
  pdfData: string,
  fileName: string,
  options?: { preferMineru?: boolean }
): boolean {
  return buildNativePdfRequestBody(connection, pdfData, fileName, options) !== null;
}

/** Computes exact UTF-8 byte length without allocating a full multi-MB Uint8Array copy. */
function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // Surrogate pair (4 UTF-8 bytes)
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Builds the serialized JSON body once if its UTF-8 byte length fits within
 * `MAX_PDF_REQUEST_BYTES`, avoiding double multi-MB JSON serialization.
 */
export function buildNativePdfRequestBody(
  connection: PdfImportConnection,
  pdfData: string,
  fileName: string,
  options?: { preferMineru?: boolean; skipMineru?: boolean }
): string | null {
  const body = JSON.stringify({
    ...connection,
    format: "pdf",
    pdfData: normalizePdfDataUrl(pdfData),
    fileName,
    ...(options?.preferMineru ? { preferMineru: true } : {}),
    ...(options?.skipMineru ? { skipMineru: true } : {}),
  });
  return utf8ByteLength(body) <= MAX_PDF_REQUEST_BYTES ? body : null;
}

export async function requestNativePdfImport(
  connection: PdfImportConnection,
  pdfData: string,
  fileName: string,
  signal?: AbortSignal,
  options?: { preferMineru?: boolean; skipMineru?: boolean; prebuiltBody?: string }
) {
  if (options?.prebuiltBody !== undefined) {
    if (utf8ByteLength(options.prebuiltBody) > MAX_PDF_REQUEST_BYTES) {
      throw new ResumeImportError("requestTooLarge", 413);
    }
    return postSerializedResumeImport(connection, options.prebuiltBody, signal);
  }
  return requestResumeImport(
    connection,
    {
      format: "pdf",
      pdfData: normalizePdfDataUrl(pdfData),
      fileName,
      ...(options?.preferMineru ? { preferMineru: true } : {}),
      ...(options?.skipMineru ? { skipMineru: true } : {}),
    },
    signal
  );
}

export async function requestMarkdownImport(connection: PdfImportConnection, markdown: string, signal?: AbortSignal) {
  return requestResumeImport(connection, { format: "markdown", markdown: validateMarkdownInput(markdown) }, signal);
}

async function requestResumeImport(connection: PdfImportConnection, payload: object, signal?: AbortSignal) {
  const body = JSON.stringify({ ...connection, ...payload });
  if (utf8ByteLength(body) > MAX_PDF_REQUEST_BYTES) throw new ResumeImportError("requestTooLarge", 413);
  return postSerializedResumeImport(connection, body, signal);
}

async function postSerializedResumeImport(connection: PdfImportConnection, body: string, signal?: AbortSignal) {
  try {
    const response = await fetchAIClient(connection, "/api/resume-import", {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
      signal: combineAbortSignals([
        AbortSignal.timeout(PDF_IMPORT_TIMEOUT_MS + 10_000),
        ...(signal ? [signal] : []),
      ]),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new ResumeImportError(data?.code || (response.status === 413 ? "requestTooLarge" : "upstreamError"));
    if (!data) throw new ResumeImportError("invalidOutput");
    return data;
  } catch (error) {
    if (signal?.aborted) throw new ResumeImportError("cancelled");
    if (error instanceof ResumeImportError) throw error;
    throw new ResumeImportError(error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name) ? "timeout" : "networkError");
  }
}

export function pdfImportErrorMessage(error: unknown, t: Translator, fallbackCode = "invalidPdf") {
  const code = error instanceof ResumeImportError ? error.code : fallbackCode;
  const key = `dashboard.resumes.importDialog.errors.${code}`;
  const message = t(key);
  return message === key ? t("dashboard.resumes.importDialog.importFailed") : message;
}
