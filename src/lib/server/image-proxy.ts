import { combineAbortSignals } from "../abort-signal";
import { ResumeImportError } from "../resume-import-schema";
import { fetchPublicResource } from "./public-fetch";
import { assertPublicEndpointUrl, fetchWithPinnedAddresses } from "./ssrf";

const MAX_PROXY_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const IMAGE_PROXY_TIMEOUT_MS = 10_000;

const ALLOWED_BITMAP_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
]);

function sniffBitmapMime(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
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
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // GIF: "GIF87a" or "GIF89a"
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }

  // WebP: "RIFF" .... "WEBP"
  if (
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

  // AVIF: ISO BMFF box with "ftyp" at offset 4 and brand "avif" / "avis"
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const headerSlice = Buffer.from(
      bytes.subarray(8, Math.min(bytes.byteLength, 32))
    ).toString("ascii");
    if (headerSlice.includes("avif") || headerSlice.includes("avis")) {
      return "image/avif";
    }
  }

  return null;
}

function normalizeDeclaredMime(raw: string | null): string {
  if (!raw) return "";
  const base = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  return base === "image/jpg" ? "image/jpeg" : base;
}

async function readBoundedBytes(
  response: Response,
  maxBytes: number
): Promise<Uint8Array> {
  const declaredLength = Number(response.headers.get("content-length") || "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new ResumeImportError("requestTooLarge", 413);
  }

  if (!response.body) {
    throw new ResumeImportError("invalidRequest", 400);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ResumeImportError("requestTooLarge", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function hasEnvHttpProxy(): boolean {
  return Boolean(
    typeof process !== "undefined" &&
      (process.env.HTTPS_PROXY ||
        process.env.https_proxy ||
        process.env.HTTP_PROXY ||
        process.env.http_proxy)
  );
}

/**
 * Hardened image proxy handler:
 * - Always validates public http(s) endpoints with `allowPrivate: false` (never bypassed by ALLOW_PRIVATE_AI_ENDPOINTS).
 * - Disables automatic redirects (`redirect: "manual"`) and pins DNS against rebinding.
 * - Enforces timeout and 5 MB streaming size ceiling.
 * - Allows ONLY safe raster bitmap formats (PNG/JPEG/WebP/GIF/AVIF) verified by magic bytes;
 *   rejects HTML and SVG to prevent same-origin XSS.
 * - Emits `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`.
 */
export async function handleImageProxyRequest(
  request: Request,
  fetcher: typeof fetch = fetch
): Promise<Response> {
  try {
    const { searchParams } = new URL(request.url);
    const imageUrl = searchParams.get("url")?.trim();

    if (!imageUrl) {
      return Response.json({ error: "Missing image URL parameter" }, { status: 400 });
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(imageUrl);
    } catch {
      return Response.json({ error: "Invalid image URL" }, { status: 400 });
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return Response.json({ error: "Only HTTP and HTTPS protocols are supported" }, { status: 400 });
    }

    const verifiedAddresses = await assertPublicEndpointUrl(imageUrl, {
      resolveDns: fetcher === fetch,
      allowPrivate: false,
    });

    const isSchoolLogo =
      parsedUrl.protocol === "https:" &&
      parsedUrl.host === "universitylogos.top" &&
      parsedUrl.pathname.startsWith("/uni_logo/") &&
      !parsedUrl.search;

    const signal = combineAbortSignals([
      request.signal,
      AbortSignal.timeout(IMAGE_PROXY_TIMEOUT_MS),
    ]);

    const fetchInit: RequestInit = {
      method: "GET",
      redirect: "manual",
      signal,
      headers: {
        "User-Agent": "NamResume/1.0",
        Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        Referer: parsedUrl.origin,
      },
    };

    let response: Response;
    try {
      if (fetcher !== fetch) {
        response = await fetcher(imageUrl, fetchInit);
      } else if (isSchoolLogo && hasEnvHttpProxy()) {
        response = await fetchPublicResource(imageUrl, fetchInit);
      } else if (verifiedAddresses.length > 0) {
        response = await fetchWithPinnedAddresses(imageUrl, fetchInit, verifiedAddresses);
      } else {
        response = await fetchPublicResource(imageUrl, fetchInit);
      }
    } catch (error) {
      if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) {
        return Response.json({ error: "Image request timed out" }, { status: 504 });
      }
      return Response.json({ error: "Failed to fetch image" }, { status: 502 });
    }

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      return Response.json({ error: "Redirects are not allowed for proxied images" }, { status: 502 });
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const status = response.status >= 500 ? 502 : response.status;
      return Response.json({ error: "Upstream image server returned an error" }, { status });
    }

    const declaredMime = normalizeDeclaredMime(response.headers.get("content-type"));
    if (
      declaredMime &&
      declaredMime !== "application/octet-stream" &&
      !ALLOWED_BITMAP_MIMES.has(declaredMime)
    ) {
      await response.body?.cancel().catch(() => {});
      return Response.json(
        { error: "Unsupported image media type" },
        { status: 415, headers: { "Cache-Control": "no-store" } }
      );
    }

    const imageBytes = await readBoundedBytes(response, MAX_PROXY_IMAGE_BYTES);
    if (imageBytes.byteLength === 0) {
      return Response.json({ error: "Image content is empty" }, { status: 400 });
    }

    const sniffedMime = sniffBitmapMime(imageBytes);
    if (!sniffedMime || !ALLOWED_BITMAP_MIMES.has(sniffedMime)) {
      return Response.json(
        { error: "Invalid or unsupported image binary content" },
        { status: 415, headers: { "Cache-Control": "no-store" } }
      );
    }

    const cacheHeaders: Record<string, string> = isSchoolLogo
      ? { "Cache-Control": "private, max-age=3600" }
      : {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
          Pragma: "no-cache",
          Expires: "0",
        };

    return new Response(Buffer.from(imageBytes), {
      status: 200,
      headers: {
        "Content-Type": sniffedMime,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        ...cacheHeaders,
      },
    });
  } catch (error) {
    if (error instanceof ResumeImportError) {
      const status =
        error.code === "requestTooLarge"
          ? 413
          : error.code === "invalidEndpoint"
            ? 400
            : error.status;
      return Response.json(
        { error: error.code === "requestTooLarge" ? "Image exceeds 5MB limit" : "Invalid image URL" },
        { status }
      );
    }
    return Response.json({ error: "Failed to process image request" }, { status: 500 });
  }
}
