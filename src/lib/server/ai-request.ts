import { MAX_PDF_REQUEST_BYTES } from "../../config/pdf-import";
import { ResumeImportError } from "../resume-import-schema";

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
        await reader.cancel();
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

