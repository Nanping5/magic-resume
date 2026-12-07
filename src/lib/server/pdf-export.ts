import { existsSync } from "node:fs";
import type { Browser } from "puppeteer-core";
import { readLimitedJson } from "./ai-request";

export type ServerExportFormat = "pdf" | "long-pdf" | "long-png";

const MAX_EXPORT_BODY_BYTES = 8 * 1024 * 1024; // 8MB (supports embedded base64 photos)
const MAX_CONTENT_LENGTH = 5 * 1024 * 1024;
const MAX_STYLES_LENGTH = 2 * 1024 * 1024;
const EXPORT_TIMEOUT_MS = 40_000;
const A4_WIDTH_IN = "8.2677in";
const A4_HEIGHT_IN = "11.6929in";
const A4_WIDTH_PX = 794; // 210mm @ 96dpi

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
  if (sharedBrowserPromise) {
    try {
      const existing = await sharedBrowserPromise;
      if (existing.connected) {
        return existing;
      }
    } catch {
      // Fall through to relaunch
    }
    sharedBrowserPromise = null;
  }

  sharedBrowserPromise = (async () => {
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
      sharedBrowserPromise = null;
    });

    const g = globalThis as typeof globalThis & {
      __namShutdownHooks?: Array<() => Promise<void> | void>;
    };
    g.__namShutdownHooks ??= [];
    g.__namShutdownHooks.push(() => closeExportBrowser());

    return browser;
  })();

  try {
    return await sharedBrowserPromise;
  } catch (error) {
    sharedBrowserPromise = null;
    throw error;
  }
}

export async function closeExportBrowser(): Promise<void> {
  if (!sharedBrowserPromise) return;
  const pending = sharedBrowserPromise;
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

function buildRenderHtml(params: {
  content: string;
  styles: string;
  origin: string;
  format: ServerExportFormat;
  margin: number;
}): string {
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

  return `<!DOCTYPE html>
<html lang="zh">
  <head>
    <meta charset="utf-8" />
    <base href="${params.origin}/" />
    <style>${params.styles}</style>
    <style>${extraCss}</style>
  </head>
  <body>${params.content}</body>
</html>`;
}

export async function renderResumeOnServer(params: {
  content: string;
  styles: string;
  margin: number;
  format: ServerExportFormat;
  origin: string;
}): Promise<{ buffer: Uint8Array; contentType: string }> {
  const browser = await getBrowser();
  const page = await browser.newPage();

  try {
    await page.setViewport({
      width: A4_WIDTH_PX,
      height: 1123,
      deviceScaleFactor: params.format === "long-png" ? 2 : 1,
    });

    // Block external non-same-origin/non-data network requests so malformed or
    // unreachable third-party resources never hang export or cause SSRF.
    const allowedOrigin = new URL(params.origin).origin;
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      if (
        url.startsWith("data:") ||
        url.startsWith("blob:") ||
        url.startsWith("about:") ||
        url.startsWith(`${allowedOrigin}/`)
      ) {
        void req.continue();
      } else {
        void req.abort("blockedbyclient");
      }
    });

    const html = buildRenderHtml(params);
    await page.setContent(html, {
      waitUntil: "networkidle0",
      timeout: EXPORT_TIMEOUT_MS,
    });

    // Ensure all sliced web fonts and images finish loading and decoding
    await page.evaluate(async () => {
      if (document.fonts?.ready) {
        await document.fonts.ready;
      }
      const images = Array.from(document.images);
      await Promise.all(
        images.map((img) =>
          img.complete
            ? img.decode().catch(() => {})
            : new Promise<void>((resolve) => {
                img.onload = () => resolve();
                img.onerror = () => resolve();
              })
        )
      );
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );
    });

    if (params.format === "long-png") {
      const measuredHeight = await page.evaluate(() => {
        const root =
          document.querySelector<HTMLElement>("#resume-preview") ||
          document.body;
        return Math.max(
          Math.ceil(root.getBoundingClientRect().height),
          root.scrollHeight,
          100
        );
      });

      await page.setViewport({
        width: A4_WIDTH_PX,
        height: Math.min(measuredHeight, 16000),
        deviceScaleFactor: 2,
      });

      const screenshot = await page.screenshot({
        type: "png",
        fullPage: true,
      });
      return {
        buffer: new Uint8Array(screenshot),
        contentType: "image/png",
      };
    }

    if (params.format === "long-pdf") {
      const measuredHeightPx = await page.evaluate(() => {
        const root =
          document.querySelector<HTMLElement>("#resume-preview") ||
          document.body;
        return Math.max(
          Math.ceil(root.getBoundingClientRect().height),
          root.scrollHeight,
          100
        );
      });

      const pdfBuffer = await page.pdf({
        width: `${A4_WIDTH_PX}px`,
        height: `${measuredHeightPx + 8}px`,
        printBackground: true,
        margin: { top: "0px", right: "0px", bottom: "0px", left: "0px" },
        pageRanges: "1",
      });

      return {
        buffer: new Uint8Array(pdfBuffer),
        contentType: "application/pdf",
      };
    }

    // Standard multi-page / auto-one-page A4 vector PDF
    const marginPx = `${params.margin}px`;
    const pdfBuffer = await page.pdf({
      width: A4_WIDTH_IN,
      height: A4_HEIGHT_IN,
      printBackground: true,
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
  } finally {
    await page.close().catch(() => {});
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

    const requestUrl = new URL(request.url);
    const { buffer, contentType } = await renderResumeOnServer({
      content,
      styles,
      margin,
      format,
      origin: requestUrl.origin,
    });

    return new Response(Buffer.from(buffer), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[export-pdf] Failed to render resume:", error);
    const message =
      error instanceof Error ? error.message : "PDF rendering failed";
    return Response.json({ error: message }, { status: 500 });
  }
}
