import { MAX_PDF_REQUEST_BYTES } from "../../config/pdf-import";
import { ResumeImportError } from "../resume-import-schema";

export const DEFAULT_MAX_UPSTREAM_JSON_BYTES = 2 * 1024 * 1024; // 2 MB

export async function readLimitedJson(request: Request, maxBytes = MAX_PDF_REQUEST_BYTES) {
  const declaredLength = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new ResumeImportError("requestTooLarge", 413);
  }
  if (!request.body) throw new ResumeImportError("invalidRequest");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ResumeImportError("requestTooLarge", 413);
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const body = new TextDecoder().decode(merged);
    try { return JSON.parse(body); } catch { throw new ResumeImportError("invalidRequest"); }
  } finally { reader.releaseLock(); }
}

/**
 * Reads an upstream JSON response body with a strict byte ceiling to prevent
 * OOM attacks from malicious or malfunctioning custom AI endpoints.
 */
export async function readBoundedResponseJson(
  response: Response,
  maxBytes = DEFAULT_MAX_UPSTREAM_JSON_BYTES
): Promise<unknown> {
  const declaredLength = Number(response.headers.get("content-length") || "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new ResumeImportError("invalidOutput", 502);
  }
  if (!response.body) {
    throw new ResumeImportError("invalidOutput", 502);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ResumeImportError("invalidOutput", 502);
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const body = new TextDecoder().decode(merged);
    try {
      return JSON.parse(body);
    } catch {
      throw new ResumeImportError("invalidOutput", 502);
    }
  } finally {
    reader.releaseLock();
  }
}
