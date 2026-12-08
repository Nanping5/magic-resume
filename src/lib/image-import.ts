import { MAX_PDF_REQUEST_BYTES } from "../config/pdf-import";
import { ResumeImportError } from "./resume-import-schema";

export const SUPPORTED_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export type SupportedImageMimeType = (typeof SUPPORTED_IMAGE_MIME_TYPES)[number];

export const SUPPORTED_IMAGE_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
] as const;

export const IMAGE_IMPORT_ACCEPT =
  ".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp";

export const MAX_IMAGE_IMPORT_COUNT = 5;
export const MAX_IMAGE_FILE_BYTES = 10 * 1024 * 1024; // 10 MB per image
export const MIN_IMAGE_DIMENSION_PX = 50;
export const MAX_IMAGE_DIMENSION_WIDTH = 2048;
export const MAX_IMAGE_DIMENSION_HEIGHT = 6000;
export const MAX_IMAGE_PIXELS = 40_000_000;

const IMAGE_DATA_URL_PATTERN =
  /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

export function normalizeImageMimeType(
  mime: string | undefined | null
): SupportedImageMimeType | null {
  const normalized = (mime || "").trim().toLowerCase();
  if (normalized === "image/png") return "image/png";
  if (normalized === "image/jpeg" || normalized === "image/jpg") {
    return "image/jpeg";
  }
  if (normalized === "image/webp") return "image/webp";
  return null;
}

export function hasSupportedImageExtension(fileName: string): boolean {
  const lower = fileName.trim().toLowerCase();
  return SUPPORTED_IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function detectImageMimeFromBytes(
  bytes: Uint8Array
): SupportedImageMimeType | null {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

function looksLikeUnsupportedImageBytes(bytes: Uint8Array): boolean {
  // GIF: GIF87a / GIF89a
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return true;
  }
  // BMP: BM
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return true;
  }
  // TIFF: II*\0 or MM\0*
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0x49 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x2a &&
      bytes[3] === 0x00) ||
      (bytes[0] === 0x4d &&
        bytes[1] === 0x4d &&
        bytes[2] === 0x00 &&
        bytes[3] === 0x2a))
  ) {
    return true;
  }
  // ISO BMFF (HEIC / HEIF / AVIF): ....ftyp
  if (
    bytes.length >= 8 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return true;
  }
  // SVG text header
  if (bytes.length >= 4) {
    let head = "";
    const limit = Math.min(bytes.length, 64);
    for (let i = 0; i < limit; i += 1) {
      head += String.fromCharCode(bytes[i]);
    }
    if (/^\s*(?:<\?xml[\s\S]*?)?<svg\b/i.test(head)) {
      return true;
    }
  }
  return false;
}

export function isPdfMagicBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

export function validateImageFileHeader(
  meta: { name: string; type?: string; size: number },
  headerBytes: Uint8Array
): SupportedImageMimeType {
  if (!Number.isFinite(meta.size) || meta.size <= 0) {
    throw new ResumeImportError("emptyImage", 400);
  }
  if (meta.size > MAX_IMAGE_FILE_BYTES) {
    throw new ResumeImportError("imageTooLarge", 413);
  }

  const declaredMime = (meta.type || "").trim().toLowerCase();
  if (declaredMime && !normalizeImageMimeType(declaredMime)) {
    throw new ResumeImportError("unsupportedImageFormat", 400);
  }

  const trimmedName = (meta.name || "").trim();
  const hasExtension = /\.[^./\\]+$/.test(trimmedName);
  if (!declaredMime && hasExtension && !hasSupportedImageExtension(trimmedName)) {
    throw new ResumeImportError("unsupportedImageFormat", 400);
  }

  const detectedMime = detectImageMimeFromBytes(headerBytes);
  if (!detectedMime) {
    if (looksLikeUnsupportedImageBytes(headerBytes)) {
      throw new ResumeImportError("unsupportedImageFormat", 400);
    }
    throw new ResumeImportError("invalidImage", 400);
  }

  return detectedMime;
}

export function estimateBase64DecodedBytes(base64: string): number {
  const len = base64.length;
  if (len === 0) return 0;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((len * 3) / 4) - padding);
}

function decodeBase64Prefix(base64: string, maxEncodedChars = 24): Uint8Array {
  // Base64 groups must be multiples of 4 chars to decode cleanly.
  const usableLength = Math.floor(Math.min(base64.length, maxEncodedChars) / 4) * 4;
  if (usableLength < 4) return new Uint8Array(0);
  const slice = base64.slice(0, usableLength);
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(slice, "base64"));
  }
  const binary = atob(slice);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function validateImageDataUrl(dataUrl: string): {
  mimeType: SupportedImageMimeType;
  base64: string;
  decodedBytes: number;
} {
  if (typeof dataUrl !== "string") {
    throw new ResumeImportError("invalidImage", 400);
  }
  const trimmed = dataUrl.trim();
  const match = IMAGE_DATA_URL_PATTERN.exec(trimmed);
  if (!match) {
    if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(trimmed)) {
      throw new ResumeImportError("unsupportedImageFormat", 400);
    }
    throw new ResumeImportError("invalidImage", 400);
  }

  const declaredMime = match[1] as SupportedImageMimeType;
  const base64 = match[2];
  const decodedBytes = estimateBase64DecodedBytes(base64);
  if (decodedBytes <= 0) {
    throw new ResumeImportError("emptyImage", 400);
  }
  if (decodedBytes > MAX_IMAGE_FILE_BYTES) {
    throw new ResumeImportError("imageTooLarge", 413);
  }

  const headerBytes = decodeBase64Prefix(base64, 24);
  const detectedMime = detectImageMimeFromBytes(headerBytes);
  if (!detectedMime) {
    if (looksLikeUnsupportedImageBytes(headerBytes)) {
      throw new ResumeImportError("unsupportedImageFormat", 400);
    }
    throw new ResumeImportError("invalidImage", 400);
  }
  if (detectedMime !== declaredMime) {
    throw new ResumeImportError("invalidImage", 400);
  }

  return { mimeType: declaredMime, base64, decodedBytes };
}

export function validateImageDataUrlList(
  images: unknown,
  maxRequestBytes = MAX_PDF_REQUEST_BYTES
): string[] {
  if (!Array.isArray(images) || images.length === 0) {
    throw new ResumeImportError("invalidImage", 400);
  }
  if (images.length > MAX_IMAGE_IMPORT_COUNT) {
    throw new ResumeImportError("tooManyImages", 400);
  }

  const validated: string[] = [];
  let totalChars = 0;
  for (const item of images) {
    if (typeof item !== "string") {
      throw new ResumeImportError("invalidImage", 400);
    }
    const trimmed = item.trim();
    validateImageDataUrl(trimmed);
    totalChars += trimmed.length;
    if (totalChars > maxRequestBytes) {
      throw new ResumeImportError("imageRequestTooLarge", 413);
    }
    validated.push(trimmed);
  }

  return validated;
}

export function computeTargetImageDimensions(
  width: number,
  height: number
): { width: number; height: number; needsResize: boolean } {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new ResumeImportError("invalidImage", 400);
  }
  if (width < MIN_IMAGE_DIMENSION_PX || height < MIN_IMAGE_DIMENSION_PX) {
    throw new ResumeImportError("imageTooSmall", 400);
  }

  let scale = Math.min(
    1,
    MAX_IMAGE_DIMENSION_WIDTH / width,
    MAX_IMAGE_DIMENSION_HEIGHT / height
  );
  const scaledPixels = width * scale * (height * scale);
  if (scaledPixels > MAX_IMAGE_PIXELS) {
    scale *= Math.sqrt(MAX_IMAGE_PIXELS / scaledPixels);
  }

  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));
  return {
    width: targetWidth,
    height: targetHeight,
    needsResize: targetWidth < width || targetHeight < height,
  };
}

export function isPdfWorkerLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /setting up fake worker failed|failed to fetch dynamically imported module|module script|mime type|pdf\.worker/i.test(
    error.message
  );
}

export function withCacheBustParam(url: string, version = "2"): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}v=${encodeURIComponent(version)}`;
}
