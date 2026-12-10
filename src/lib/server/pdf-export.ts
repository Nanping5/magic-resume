import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, relative, resolve } from "node:path";
import type { Browser, HTTPRequest } from "puppeteer-core";
import { ResumeImportError } from "../resume-import-schema";
import { readLimitedJson } from "./ai-request";

export type ServerExportFormat = "pdf" | "long-pdf" | "long-png";

const MAX_EXPORT_BODY_BYTES = 8 * 1024 * 1024; // 8MB (supports embedded base64 photos)
const MAX_CONTENT_LENGTH = 5 * 1024 * 1024;
const MAX_STYLES_LENGTH = 2 * 1024 * 1024;
const EXPORT_TIMEOUT_MS = 40_000;
const A4_WIDTH_IN = "8.2677in";
const A4_HEIGHT_IN = "11.6929in";
const A4_WIDTH_PX = 794; // 210mm @ 96dpi
const MAX_LONG_EXPORT_HEIGHT_PX = 16_000;
const MAX_PDF_PAGES = 20;
const DEFAULT_MAX_CONCURRENT_EXPORTS = 3;
const SYNTHETIC_EXPORT_ORIGIN = "https://resume-export.invalid";

const FONT_MIME_BY_EXT: Record<string, string> = {
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

const SAFE_DATA_URL_PREFIXES = [
  "data:image/png;",
  "data:image/jpeg;",
  "data:image/jpg;",
  "data:image/webp;",
  "data:image/gif;",
  "data:image/avif;",
  "data:font/",
  "data:application/font-",
  "data:application/octet-stream;",
];

const SYSTEM_CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

let sharedBrowserPromise: Promise<Browser> | null = null;
let shutdownHookRegistered = false;
let activeExports = 0;

const localFontCache = new Map<string, { body: Buffer; contentType: string }>();
const MAX_LOCAL_FONT_CACHE_ENTRIES = 64;

function getMaxConcurrentExports(): number {
  const raw = process.env.PDF_EXPORT_MAX_CONCURRENCY?.trim();
  if (!raw) return DEFAULT_MAX_CONCURRENT_EXPORTS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_MAX_CONCURRENT_EXPORTS;
  return Math.min(parsed, 8);
}

function getFontRoots(): string[] {
  const candidates = [
    resolve(process.cwd(), "dist/client/fonts/resume"),
    resolve(process.cwd(), "public/fonts/resume"),
  ];
  const roots: string[] = [];
  for (const dir of candidates) {
    if (!existsSync(dir)) continue;
    try {
      roots.push(realpathSync(dir));
    } catch {
      // Ignore inaccessible directory
    }
  }
  return roots;
}

/**
 * Safely resolves `/fonts/resume/<file>` requests from local disk regardless of
 * the request's Host or protocol (so HTTPS reverse proxies with TRUST_PROXY=false
 * still load custom Chinese fonts, and Chromium never performs outbound network I/O).
 */
export function resolveLocalResumeFont(
  rawUrl: string
): { body: Buffer; contentType: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }

  if (decodedPathname.includes("\0") || !decodedPathname.startsWith("/fonts/resume/")) {
    return null;
  }

  const relSegment = decodedPathname.slice("/fonts/resume/".length);
  if (!relSegment || relSegment.includes("/") || relSegment.includes("\\") || relSegment.includes("..")) {
    return null;
  }

  const ext = extname(relSegment).toLowerCase();
  const contentType = FONT_MIME_BY_EXT[ext];
  if (!contentType) {
    return null;
  }

  const cached = localFontCache.get(relSegment);
  if (cached) {
    return cached;
  }

  for (const root of getFontRoots()) {
    const candidate = resolve(root, relSegment);
    if (!existsSync(candidate)) continue;
    try {
      const real = realpathSync(candidate);
      const rel = relative(root, real);
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
      const stats = statSync(real);
      if (!stats.isFile()) continue;
      const entry = { body: readFileSync(real), contentType };
      if (localFontCache.size >= MAX_LOCAL_FONT_CACHE_ENTRIES) {
        const firstKey = localFontCache.keys().next().value;
        if (firstKey) localFontCache.delete(firstKey);
      }
      localFontCache.set(relSegment, entry);
      return entry;
    } catch {
      continue;
    }
  }

  return null;
}

function runToFixedPoint(input: string, transform: (value: string) => string): string {
  let prev = input;
  for (let i = 0; i < 8; i += 1) {
    const next = transform(prev);
    if (next === prev) return next;
    prev = next;
  }
  return prev;
}

/**
 * Strips style breakout, external @import rules, and legacy scriptable CSS expressions.
 */
export function sanitizeExportCss(css: string): string {
  if (!css) return "";
  const stripped = runToFixedPoint(css, (value) =>
    value
      .replace(/<\/\s*style[^>]*>/gi, "")
      .replace(/<\s*script\b[\s\S]*?<\/\s*script\s*>/gi, "")
      .replace(/<\s*\/?\s*(?:script|iframe|object|embed|meta|base|link)\b[^>]*>/gi, "")
      .replace(/@import\b[^;{}]*(?:;|$)/gi, "")
      .replace(/expression\s*\(/gi, "/*blocked*/(")
      .replace(/javascript\s*:/gi, "blocked:")
  );
  // Prevent any residual `</` sequence from closing the enclosing <style> element.
  return stripped.replace(/<\//g, "<\\/");
}

/**
 * Defense-in-depth HTML sanitization for server-side PDF rendering (paired with
 * `page.setJavaScriptEnabled(false)` and full network blocking).
 */
export function sanitizeExportHtml(html: string): string {
  if (!html) return "";
  return runToFixedPoint(html, (value) =>
    value
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<\s*(script|iframe|object|embed|noscript|foreignobject)\b[\s\S]*?<\/\s*\1\s*>/gi, "")
      .replace(/<\s*\/?\s*(script|iframe|object|embed|meta|base|link|form|noscript|foreignobject)\b[^>]*>/gi, "")
      .replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/\s+srcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(
        /(\b(?:href|src|xlink:href|action|formaction)\s*=\s*["']?)\s*(?:javascript|vbscript|data\s*:\s*text\/html|data\s*:\s*application\/xhtml)/gi,
        "$1about:blank#"
      )
  );
}

async function resolveChromeExecutable(): Promise<string | null> {
  const envPath =
    process.env.PDF_CHROME_EXECUTABLE_PATH?.trim() ||
    process.env.PUPPETEER_EXECUTABLE_PATH?.trim() ||
    process.env.CHROME_PATH?.trim();
  if (envPath && existsSync(envPath)) {
    return envPath;
  }

  try {
    const puppeteer = await import("puppeteer");
    const bundled = puppeteer.default?.executablePath?.() ?? puppeteer.executablePath?.();
    if (bundled && existsSync(bundled)) {
      return bundled;
    }
  } catch {
    // Fall through to system Chrome / @sparticuz/chromium
  }

  for (const candidate of SYSTEM_CHROME_CANDIDATES) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  try {
    const chromiumPkg = await import("@sparticuz/chromium");
    const sparticuzPath = await chromiumPkg.default?.executablePath?.();
    if (sparticuzPath && existsSync(sparticuzPath)) {
      return sparticuzPath;
    }
  } catch {
    // No headless browser found
  }

  return null;
}

async function getBrowser(): Promise<Browser> {
  const currentPromise = sharedBrowserPromise;
  if (currentPromise) {
    try {
      const existing = await currentPromise;
      if (existing.connected) {
        return existing;
      }
    } catch {
      // Fall through to relaunch
    }
    if (sharedBrowserPromise === currentPromise) {
      sharedBrowserPromise = null;
    }
  }

  if (sharedBrowserPromise) {
    return sharedBrowserPromise;
  }

  const launchingPromise = (async () => {
    const executablePath = await resolveChromeExecutable();
    if (!executablePath) {
      throw new Error(
        "No Chromium/Chrome executable found for server-side PDF rendering."
      );
    }

    const puppeteerCore = await import("puppeteer-core");
    const launchFn = puppeteerCore.default?.launch ?? puppeteerCore.launch;
    const browser = await launchFn({
      executablePath,
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--font-render-hinting=none",
      ],
    });

    browser.on("disconnected", () => {
      if (sharedBrowserPromise === launchingPromise) {
        sharedBrowserPromise = null;
      }
    });

    if (!shutdownHookRegistered) {
      shutdownHookRegistered = true;
      const g = globalThis as typeof globalThis & {
        __namShutdownHooks?: Array<() => Promise<void> | void>;
      };
      g.__namShutdownHooks ??= [];
      g.__namShutdownHooks.push(() => closeExportBrowser());
    }

    return browser;
  })();

  sharedBrowserPromise = launchingPromise;

  try {
    return await launchingPromise;
  } catch (error) {
    if (sharedBrowserPromise === launchingPromise) {
      sharedBrowserPromise = null;
    }
    throw error;
  }
}

export async function closeExportBrowser(): Promise<void> {
  const pending = sharedBrowserPromise;
  if (!pending) return;
  sharedBrowserPromise = null;
  try {
    const browser = await pending;
    await browser.close();
  } catch {
    // Ignore shutdown errors
  }
}

function sanitizeMargin(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(Math.round(num), 200);
}

function parseFormat(value: unknown): ServerExportFormat {
  if (value === "long-pdf" || value === "long-png") {
    return value;
  }
  return "pdf";
}

export function buildRenderHtml(params: {
  content: string;
  styles: string;
  format: ServerExportFormat;
  margin: number;
}): string {
  const safeStyles = sanitizeExportCss(params.styles);
  const safeContent = sanitizeExportHtml(params.content);
  const isLong = params.format === "long-pdf" || params.format === "long-png";
  const extraCss = isLong
    ? `
      html, body {
        margin: 0 !important;
        padding: 0 !important;
        width: ${A4_WIDTH_PX}px !important;
        background: #ffffff !important;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      #resume-preview {
        width: ${A4_WIDTH_PX}px !important;
        padding: ${params.margin}px !important;
        box-sizing: border-box !important;
        background: #ffffff !important;
        min-height: 0 !important;
        height: auto !important;
      }
      #resume-preview .min-h-screen,
      #resume-preview .min-h-full,
      #resume-preview .editorial-print-container {
        min-height: 0 !important;
        height: auto !important;
      }
      .page-break-line { display: none !important; }
    `
    : `
      html, body {
        margin: 0 !important;
        padding: 0 !important;
        background: #ffffff !important;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      .page-break-line { display: none !important; }
    `;

  // Use a synthetic, non-routable base origin rather than untrusted Host headers.
  return `<!DOCTYPE html>
<html lang="zh">
  <head>
    <meta charset="utf-8" />
    <base href="${SYNTHETIC_EXPORT_ORIGIN}/" />
    <style>${safeStyles}</style>
    <style>${extraCss}</style>
  </head>
  <body>${safeContent}</body>
</html>`;
}

function isAllowedInlineDataUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return SAFE_DATA_URL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

async function handleInterceptedRequest(req: HTTPRequest): Promise<void> {
  const url = req.url();
  if (url === "about:blank" || url.startsWith("about:blank#")) {
    await req.continue().catch(() => {});
    return;
  }

  if (url.startsWith("data:")) {
    if (isAllowedInlineDataUrl(url)) {
      await req.continue().catch(() => {});
    } else {
      await req.abort("blockedbyclient").catch(() => {});
    }
    return;
  }

  // Only local resume font slices are fulfilled — directly from disk, never over the network.
  if (req.method() === "GET") {
    const localFont = resolveLocalResumeFont(url);
    if (localFont) {
      await req
        .respond({
          status: 200,
          contentType: localFont.contentType,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "public, max-age=31536000, immutable",
          },
          body: localFont.body,
        })
        .catch(() => {});
      return;
    }
  }

  await req.abort("blockedbyclient").catch(() => {});
}

class ExportConcurrencyError extends Error {
  constructor() {
    super("Export concurrency limit reached");
    this.name = "ExportConcurrencyError";
  }
}

class ExportTimeoutError extends Error {
  constructor(message = "PDF export timed out") {
    super(message);
    this.name = "TimeoutError";
  }
}

class ExportAbortedError extends Error {
  constructor() {
    super("PDF export aborted by client");
    this.name = "AbortError";
  }
}

export async function renderResumeOnServer(params: {
  content: string;
  styles: string;
  margin: number;
  format: ServerExportFormat;
  signal?: AbortSignal;
}): Promise<{ buffer: Uint8Array; contentType: string }> {
  const maxConcurrency = getMaxConcurrentExports();
  if (activeExports >= maxConcurrency) {
    throw new ExportConcurrencyError();
  }
  if (params.signal?.aborted) {
    throw new ExportAbortedError();
  }

  activeExports += 1;
  const browser = await getBrowser().catch((err) => {
    activeExports = Math.max(0, activeExports - 1);
    throw err;
  });

  const context = await browser.createBrowserContext().catch((err) => {
    activeExports = Math.max(0, activeExports - 1);
    throw err;
  });

  let page: Awaited<ReturnType<typeof context.newPage>> | null = null;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let onAbort: (() => void) | null = null;

  const cleanup = async () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (onAbort && params.signal) {
      params.signal.removeEventListener("abort", onAbort);
      onAbort = null;
    }
    const closingPage = page;
    page = null;
    await closingPage?.close().catch(() => {});
    await context.close().catch(() => {});
  };

  try {
    page = await context.newPage();
    // Completely disable JavaScript execution inside the rendered page.
    // Note: CDP `page.evaluate()` still operates normally when page JS is disabled.
    await page.setJavaScriptEnabled(false);

    const abortPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        void cleanup();
        reject(new ExportTimeoutError());
      }, EXPORT_TIMEOUT_MS);

      onAbort = () => {
        if (settled) return;
        settled = true;
        void cleanup();
        reject(new ExportAbortedError());
      };
      if (params.signal) {
        if (params.signal.aborted) {
          onAbort();
        } else {
          params.signal.addEventListener("abort", onAbort, { once: true });
        }
      }
    });

    const activePage = page;

    const renderWork = (async (): Promise<{
      buffer: Uint8Array;
      contentType: string;
    }> => {
      await activePage.setViewport({
        width: A4_WIDTH_PX,
        height: 1123,
        deviceScaleFactor: params.format === "long-png" ? 2 : 1,
      });

      await activePage.setRequestInterception(true);
      activePage.on("request", (req) => {
        void handleInterceptedRequest(req).catch(() => {});
      });

      const html = buildRenderHtml({
        content: params.content,
        styles: params.styles,
        format: params.format,
        margin: params.margin,
      });

      await activePage.setContent(html, {
        waitUntil: "networkidle0",
        timeout: EXPORT_TIMEOUT_MS,
      });

      // Ensure all sliced web fonts and images finish loading and decoding.
      // Note: With page JavaScript disabled, DOM event handlers (img.onload/onerror)
      // and requestAnimationFrame callbacks do not run, while document.fonts.ready
      // and img.decode() still resolve cleanly via CDP.
      await activePage.evaluate(async () => {
        if (document.fonts?.ready) {
          await document.fonts.ready;
        }
        const images = Array.from(document.images);
        await Promise.all(images.map((img) => img.decode().catch(() => {})));
        void document.body.offsetHeight;
      });

      if (params.format === "long-png") {
        const measuredHeight = await activePage.evaluate(() => {
          const root =
            document.querySelector<HTMLElement>("#resume-preview") ||
            document.body;
          return Math.max(
            Math.ceil(root.getBoundingClientRect().height),
            root.scrollHeight,
            100
          );
        });

        const clampedHeight = Math.min(
          Math.max(measuredHeight, 100),
          MAX_LONG_EXPORT_HEIGHT_PX
        );

        await activePage.setViewport({
          width: A4_WIDTH_PX,
          height: clampedHeight,
          deviceScaleFactor: 2,
        });

        // Use explicit bounded clip rather than unbounded `fullPage: true`
        const screenshot = await activePage.screenshot({
          type: "png",
          clip: {
            x: 0,
            y: 0,
            width: A4_WIDTH_PX,
            height: clampedHeight,
          },
        });
        return {
          buffer: new Uint8Array(screenshot),
          contentType: "image/png",
        };
      }

      if (params.format === "long-pdf") {
        const measuredHeightPx = await activePage.evaluate(() => {
          const root =
            document.querySelector<HTMLElement>("#resume-preview") ||
            document.body;
          return Math.max(
            Math.ceil(root.getBoundingClientRect().height),
            root.scrollHeight,
            100
          );
        });

        const clampedHeightPx = Math.min(
          Math.max(measuredHeightPx + 8, 100),
          MAX_LONG_EXPORT_HEIGHT_PX
        );

        const pdfBuffer = await activePage.pdf({
          width: `${A4_WIDTH_PX}px`,
          height: `${clampedHeightPx}px`,
          printBackground: true,
          margin: { top: "0px", right: "0px", bottom: "0px", left: "0px" },
          pageRanges: "1",
        });

        return {
          buffer: new Uint8Array(pdfBuffer),
          contentType: "application/pdf",
        };
      }

      // Standard multi-page / auto-one-page A4 vector PDF with hard page cap
      const marginPx = `${params.margin}px`;
      const pdfBuffer = await activePage.pdf({
        width: A4_WIDTH_IN,
        height: A4_HEIGHT_IN,
        printBackground: true,
        pageRanges: `1-${MAX_PDF_PAGES}`,
        margin: {
          top: marginPx,
          right: marginPx,
          bottom: marginPx,
          left: marginPx,
        },
      });

      return {
        buffer: new Uint8Array(pdfBuffer),
        contentType: "application/pdf",
      };
    })();

    const result = await Promise.race([renderWork, abortPromise]);
    settled = true;
    return result;
  } finally {
    settled = true;
    await cleanup();
    activeExports = Math.max(0, activeExports - 1);
  }
}

export async function handlePdfExportRequest(
  request: Request
): Promise<Response> {
  try {
    const body = (await readLimitedJson(
      request,
      MAX_EXPORT_BODY_BYTES
    )) as Record<string, unknown>;

    const content = typeof body.content === "string" ? body.content : "";
    const styles = typeof body.styles === "string" ? body.styles : "";
    const margin = sanitizeMargin(body.margin);
    const format = parseFormat(body.format);

    if (!content.trim() || content.length > MAX_CONTENT_LENGTH) {
      return Response.json(
        { error: "Invalid or oversized resume content." },
        { status: 400 }
      );
    }

    if (styles.length > MAX_STYLES_LENGTH) {
      return Response.json(
        { error: "Stylesheet payload exceeds limit." },
        { status: 400 }
      );
    }

    const { buffer, contentType } = await renderResumeOnServer({
      content,
      styles,
      margin,
      format,
      signal: request.signal,
    });

    return new Response(Buffer.from(buffer), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof ResumeImportError) {
      const status = error.code === "requestTooLarge" ? 413 : 400;
      return Response.json(
        {
          code: error.code,
          error:
            status === 413
              ? "Export payload exceeds size limit."
              : "Invalid export request payload.",
        },
        { status }
      );
    }
    if (error instanceof ExportConcurrencyError) {
      return Response.json(
        { error: "Export service is busy, please retry shortly." },
        { status: 503, headers: { "Retry-After": "2" } }
      );
    }
    if (error instanceof ExportAbortedError) {
      return new Response(null, { status: 499 });
    }
    if (error instanceof ExportTimeoutError) {
      return Response.json(
        { error: "PDF export timed out." },
        { status: 504 }
      );
    }
    console.error("[export-pdf] Failed to render resume:", error);
    return Response.json({ error: "PDF rendering failed." }, { status: 500 });
  }
}
