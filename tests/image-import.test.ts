import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getContentType, MIME_TYPES } from "../server.mjs";
import {
  computeTargetImageDimensions,
  detectImageMimeFromBytes,
  isPdfMagicBytes,
  isPdfWorkerLoadError,
  MAX_IMAGE_FILE_BYTES,
  MAX_IMAGE_IMPORT_COUNT,
  validateImageDataUrl,
  validateImageDataUrlList,
  validateImageFileHeader,
  withCacheBustParam,
} from "../src/lib/image-import";
import { handleResumeImport, validateImportInput } from "../src/lib/server/resume-import";
import { pdfImportErrorMessage } from "../src/lib/pdf-import-client";
import { IMAGE_IMPORT_PROMPT, ResumeImportError } from "../src/lib/resume-import-schema";
import { PDF_IMPORT_PRESETS, type PdfImportProvider } from "../src/config/pdf-import";

const MINERU_ENV_KEYS = [
  "MINERU_ENABLED",
  "MINERU_API_KEY",
  "MINERU_BASE_URL",
  "MINERU_ALLOW_BYOK",
] as const;

const savedMineruEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of MINERU_ENV_KEYS) {
    savedMineruEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of MINERU_ENV_KEYS) {
    if (savedMineruEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedMineruEnv[key];
  }
});

// Minimal valid magic-header payloads for each supported image format
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const TEXT_BYTES = new TextEncoder().encode("not an image file");
const PDF_BYTES = new TextEncoder().encode("%PDF-1.4\n%test");

const VALID_PNG_DATA_URL = `data:image/png;base64,${Buffer.from(PNG_BYTES).toString("base64")}`;
const VALID_JPEG_DATA_URL = `data:image/jpeg;base64,${Buffer.from(JPEG_BYTES).toString("base64")}`;
const VALID_WEBP_DATA_URL = `data:image/webp;base64,${Buffer.from(WEBP_BYTES).toString("base64")}`;

const SAMPLE_RESUME = {
  title: "产品经理简历",
  basic: {
    name: "李四",
    title: "高级产品经理",
    email: "lisi@example.com",
    phone: "13900139000",
  },
  education: [
    {
      school: "复旦大学",
      major: "计算机科学",
      degree: "本科",
      startDate: "2016-09",
      endDate: "2020-06",
      gpa: "3.8",
      description: ["获一等奖学金"],
    },
  ],
  experience: [
    {
      company: "示例科技",
      position: "高级产品经理",
      date: "2021-07 - 2025-05",
      details: ["主导核心增长项目，转化率提升 25%"],
    },
  ],
  projects: [],
  publications: [],
  skills: ["产品规划", "数据分析"],
  selfEvaluation: ["注重用户价值与数据驱动"],
  customSections: [],
};

function makeImportRequest(body: unknown) {
  return new Request("http://localhost/api/resume-import", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

function makeImageBody(
  provider: PdfImportProvider = "openai",
  overrides: Record<string, unknown> = {}
) {
  return {
    ...PDF_IMPORT_PRESETS[provider],
    provider,
    apiKey: "test-key",
    model: "gpt-5.6-luna",
    format: "image",
    images: [VALID_PNG_DATA_URL],
    ...overrides,
  };
}

function createTranslator(locale: "zh" | "en") {
  const dict = JSON.parse(
    readFileSync(
      resolve(process.cwd(), `src/i18n/locales/${locale}.json`),
      "utf8"
    )
  );
  return (key: string) => {
    let cur: any = dict;
    for (const part of key.split(".")) {
      cur = cur?.[part];
    }
    return typeof cur === "string" ? cur : key;
  };
}

// ---------------------------------------------------------------------------
// 1. Root Cause Regression: server.mjs static MIME mapping & PDF worker helpers
// ---------------------------------------------------------------------------

test("server.mjs serves .mjs, .cjs, .otf, and .wasm with standard MIME types", () => {
  assert.equal(
    getContentType("/assets/pdf.worker.min-Cr_QfRGn.mjs"),
    "text/javascript; charset=utf-8"
  );
  assert.equal(MIME_TYPES[".mjs"], "text/javascript; charset=utf-8");
  assert.equal(
    getContentType("/assets/legacy.cjs"),
    "text/javascript; charset=utf-8"
  );
  assert.equal(getContentType("/fonts/resume/sample.otf"), "font/otf");
  assert.equal(getContentType("/assets/module.wasm"), "application/wasm");
  assert.equal(getContentType("/assets/unknown.bin"), "application/octet-stream");
});

test("PDF worker helpers bust cached URLs, detect worker load failures, and verify PDF magic bytes", () => {
  assert.equal(
    withCacheBustParam("/assets/pdf.worker.min-Cr_QfRGn.mjs", "2"),
    "/assets/pdf.worker.min-Cr_QfRGn.mjs?v=2"
  );
  assert.equal(
    withCacheBustParam("/assets/pdf.worker.min-Cr_QfRGn.mjs?foo=1", "2"),
    "/assets/pdf.worker.min-Cr_QfRGn.mjs?foo=1&v=2"
  );

  assert.equal(
    isPdfWorkerLoadError(
      new Error(
        'Setting up fake worker failed: "Failed to fetch dynamically imported module: https://resume.liuxu.icu/assets/pdf.worker.min-Cr_QfRGn.mjs".'
      )
    ),
    true
  );
  assert.equal(
    isPdfWorkerLoadError(
      new Error('Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "application/octet-stream"')
    ),
    true
  );
  assert.equal(isPdfWorkerLoadError(new Error("Invalid PDF structure")), false);

  assert.equal(isPdfMagicBytes(PDF_BYTES), true);
  assert.equal(isPdfMagicBytes(PNG_BYTES), false);
  assert.equal(isPdfMagicBytes(TEXT_BYTES), false);
});

// ---------------------------------------------------------------------------
// 2. Client/Shared Image Resume Validation
// ---------------------------------------------------------------------------

test("detectImageMimeFromBytes and validateImageFileHeader accept PNG, JPEG, and WebP", () => {
  assert.equal(detectImageMimeFromBytes(PNG_BYTES), "image/png");
  assert.equal(detectImageMimeFromBytes(JPEG_BYTES), "image/jpeg");
  assert.equal(detectImageMimeFromBytes(WEBP_BYTES), "image/webp");
  assert.equal(detectImageMimeFromBytes(GIF_BYTES), null);
  assert.equal(detectImageMimeFromBytes(TEXT_BYTES), null);

  assert.equal(
    validateImageFileHeader({ name: "resume.png", type: "image/png", size: 2048 }, PNG_BYTES),
    "image/png"
  );
  assert.equal(
    validateImageFileHeader({ name: "resume.jpg", type: "image/jpeg", size: 4096 }, JPEG_BYTES),
    "image/jpeg"
  );
  assert.equal(
    validateImageFileHeader({ name: "resume.webp", type: "", size: 4096 }, WEBP_BYTES),
    "image/webp"
  );
});

test("validateImageFileHeader rejects empty, oversized, unsupported, and spoofed files", () => {
  assert.throws(
    () => validateImageFileHeader({ name: "empty.png", type: "image/png", size: 0 }, new Uint8Array(0)),
    (err: unknown) => err instanceof ResumeImportError && err.code === "emptyImage"
  );

  assert.throws(
    () =>
      validateImageFileHeader(
        { name: "huge.png", type: "image/png", size: MAX_IMAGE_FILE_BYTES + 1 },
        PNG_BYTES
      ),
    (err: unknown) => err instanceof ResumeImportError && err.code === "imageTooLarge" && err.status === 413
  );

  for (const [name, type, bytes] of [
    ["anim.gif", "image/gif", GIF_BYTES],
    ["vector.svg", "image/svg+xml", SVG_BYTES],
    ["doc.pdf", "application/pdf", PDF_BYTES],
    ["anim.gif", "", GIF_BYTES],
    ["renamed.png", "", GIF_BYTES],
    ["vector-no-ext", "", SVG_BYTES],
  ] as const) {
    assert.throws(
      () => validateImageFileHeader({ name, type, size: 1024 }, bytes),
      (err: unknown) => err instanceof ResumeImportError && err.code === "unsupportedImageFormat",
      `expected unsupportedImageFormat for ${name} (${type})`
    );
  }

  // Plain text renamed to .png with browser-guessed MIME type must fail content magic-byte check
  assert.throws(
    () => validateImageFileHeader({ name: "fake.png", type: "image/png", size: 1024 }, TEXT_BYTES),
    (err: unknown) => err instanceof ResumeImportError && err.code === "invalidImage"
  );
});

test("computeTargetImageDimensions rejects tiny images and scales oversized screenshots safely", () => {
  assert.throws(
    () => computeTargetImageDimensions(32, 32),
    (err: unknown) => err instanceof ResumeImportError && err.code === "imageTooSmall"
  );
  assert.throws(
    () => computeTargetImageDimensions(0, 800),
    (err: unknown) => err instanceof ResumeImportError && err.code === "invalidImage"
  );

  const normal = computeTargetImageDimensions(1200, 1700);
  assert.deepEqual(normal, { width: 1200, height: 1700, needsResize: false });

  const longPage = computeTargetImageDimensions(1600, 4200);
  assert.deepEqual(longPage, { width: 1600, height: 4200, needsResize: false });

  const huge = computeTargetImageDimensions(4096, 8192);
  assert.equal(huge.needsResize, true);
  assert.ok(huge.width <= 2048);
  assert.ok(huge.height <= 6000);
});

test("validateImageDataUrl and validateImageDataUrlList enforce format, magic bytes, count, and size", () => {
  assert.equal(validateImageDataUrl(VALID_PNG_DATA_URL).mimeType, "image/png");
  assert.equal(validateImageDataUrl(VALID_JPEG_DATA_URL).mimeType, "image/jpeg");
  assert.equal(validateImageDataUrl(VALID_WEBP_DATA_URL).mimeType, "image/webp");

  // Magic bytes mismatch (JPEG bytes declared as PNG)
  const mismatched = `data:image/png;base64,${Buffer.from(JPEG_BYTES).toString("base64")}`;
  assert.throws(
    () => validateImageDataUrl(mismatched),
    (err: unknown) => err instanceof ResumeImportError && err.code === "invalidImage"
  );

  // Unsupported format in data URL
  const gifDataUrl = `data:image/gif;base64,${Buffer.from(GIF_BYTES).toString("base64")}`;
  assert.throws(
    () => validateImageDataUrl(gifDataUrl),
    (err: unknown) => err instanceof ResumeImportError && err.code === "unsupportedImageFormat"
  );

  // Exceeds single image 10 MB limit
  const overSingleBytes = Buffer.concat([PNG_BYTES, Buffer.alloc(MAX_IMAGE_FILE_BYTES + 16)]);
  const overSingleUrl = `data:image/png;base64,${overSingleBytes.toString("base64")}`;
  assert.throws(
    () => validateImageDataUrl(overSingleUrl),
    (err: unknown) => err instanceof ResumeImportError && err.code === "imageTooLarge" && err.status === 413
  );

  // Exceeds max image count (5)
  assert.throws(
    () => validateImageDataUrlList(Array(MAX_IMAGE_IMPORT_COUNT + 1).fill(VALID_PNG_DATA_URL)),
    (err: unknown) => err instanceof ResumeImportError && err.code === "tooManyImages"
  );

  // Exceeds total request size limit
  assert.throws(
    () => validateImageDataUrlList([VALID_PNG_DATA_URL, VALID_JPEG_DATA_URL], 50),
    (err: unknown) => err instanceof ResumeImportError && err.code === "imageRequestTooLarge" && err.status === 413
  );
});

// ---------------------------------------------------------------------------
// 3. Server /api/resume-import Handler Tests for Image Import & Regressions
// ---------------------------------------------------------------------------

test("handleResumeImport: successfully imports multi-image PNG/JPEG/WebP resumes via Responses protocol", async () => {
  let capturedBody: any = null;
  const response = await handleResumeImport(
    makeImportRequest(
      makeImageBody("openai", {
        protocol: "responses",
        images: [VALID_PNG_DATA_URL, VALID_JPEG_DATA_URL, VALID_WEBP_DATA_URL],
      })
    ),
    (async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body));
      return Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: JSON.stringify(SAMPLE_RESUME) }],
          },
        ],
      });
    }) as typeof fetch
  );

  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.resume.basic.name, "李四");
  assert.equal(data.resume.education[0].school, "复旦大学");
  assert.equal(data.resume.experience[0].company, "示例科技");
  assert.deepEqual(data.warnings, []);
  assert.equal(capturedBody.instructions, IMAGE_IMPORT_PROMPT);
  assert.equal(capturedBody.input[0].content.length, 4); // 1 input_text + 3 input_image
  assert.equal(capturedBody.input[0].content[1].image_url, VALID_PNG_DATA_URL);
  assert.equal(capturedBody.input[0].content[2].image_url, VALID_JPEG_DATA_URL);
  assert.equal(capturedBody.input[0].content[3].image_url, VALID_WEBP_DATA_URL);
});

test("handleResumeImport: rejects invalid, spoofed, oversized, and over-count image uploads", async () => {
  const spoofed = `data:image/png;base64,${Buffer.from("fake text payload").toString("base64")}`;
  const spoofedRes = await handleResumeImport(
    makeImportRequest(makeImageBody("openai", { images: [spoofed] })),
    (async () => {
      throw new Error("should not call upstream");
    }) as typeof fetch
  );
  assert.equal(spoofedRes.status, 400);
  assert.equal((await spoofedRes.json()).code, "invalidImage");

  const gifUrl = `data:image/gif;base64,${Buffer.from(GIF_BYTES).toString("base64")}`;
  const gifRes = await handleResumeImport(
    makeImportRequest(makeImageBody("openai", { images: [gifUrl] })),
    (async () => {
      throw new Error("should not call upstream");
    }) as typeof fetch
  );
  assert.equal(gifRes.status, 400);
  assert.equal((await gifRes.json()).code, "unsupportedImageFormat");

  const tooManyRes = await handleResumeImport(
    makeImportRequest(
      makeImageBody("openai", {
        images: Array(MAX_IMAGE_IMPORT_COUNT + 1).fill(VALID_PNG_DATA_URL),
      })
    ),
    (async () => {
      throw new Error("should not call upstream");
    }) as typeof fetch
  );
  assert.equal(tooManyRes.status, 400);
  assert.equal((await tooManyRes.json()).code, "tooManyImages");

  // Disallow test=true or mixed pdfData on format="image"
  assert.throws(
    () => validateImportInput(makeImageBody("openai", { test: true })),
    (err: unknown) => err instanceof ResumeImportError && err.code === "invalidRequest"
  );
  assert.throws(
    () =>
      validateImportInput(
        makeImageBody("openai", {
          pdfData: `data:application/pdf;base64,${Buffer.from(PDF_BYTES).toString("base64")}`,
        })
      ),
    (err: unknown) => err instanceof ResumeImportError && err.code === "invalidRequest"
  );
});

test("handleResumeImport: returns clear error codes when image resume parsing fails", async () => {
  // 1. Model returns empty resume object (e.g., unreadable / non-resume image)
  const emptyRes = await handleResumeImport(
    makeImportRequest(makeImageBody("qwen", { model: "qwen3.8-max" })),
    (async () =>
      Response.json({
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({}) } }],
      })) as typeof fetch
  );
  assert.equal(emptyRes.status, 502);
  assert.equal((await emptyRes.json()).code, "emptyOutput");

  // 2. Model returns malformed non-JSON text
  const invalidJsonRes = await handleResumeImport(
    makeImportRequest(makeImageBody("qwen", { model: "qwen3.8-max" })),
    (async () =>
      Response.json({
        choices: [{ finish_reason: "stop", message: { content: "Sorry, cannot parse image." } }],
      })) as typeof fetch
  );
  assert.equal(invalidJsonRes.status, 502);
  assert.equal((await invalidJsonRes.json()).code, "invalidOutput");

  // 3. Model refuses content
  const refusedRes = await handleResumeImport(
    makeImportRequest(makeImageBody("openai", { protocol: "responses" })),
    (async () =>
      Response.json({
        status: "completed",
        output: [{ type: "message", content: [{ type: "refusal", refusal: "Refused" }] }],
      })) as typeof fetch
  );
  assert.equal(refusedRes.status, 422);
  assert.equal((await refusedRes.json()).code, "refused");

  // 4. Upstream service error
  const upstreamRes = await handleResumeImport(
    makeImportRequest(makeImageBody("qwen", { model: "qwen3.8-max" })),
    (async () => new Response("rate limit", { status: 429 })) as typeof fetch
  );
  assert.equal(upstreamRes.status, 429);
  assert.equal((await upstreamRes.json()).code, "rateLimited");
});

test("handleResumeImport regression: existing PDF and Markdown document imports remain intact", async () => {
  const pdfBase64 = Buffer.from(PDF_BYTES).toString("base64");
  const nativePdfRes = await handleResumeImport(
    makeImportRequest({
      provider: "openai",
      protocol: "responses",
      apiKey: "test-key",
      model: "gpt-5.6-luna",
      baseUrl: "https://api.openai.com/v1",
      format: "pdf",
      pdfData: `data:application/pdf;base64,${pdfBase64}`,
      fileName: "resume.pdf",
    }),
    (async () =>
      Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: JSON.stringify(SAMPLE_RESUME) }],
          },
        ],
      })) as typeof fetch
  );
  assert.equal(nativePdfRes.status, 200);
  assert.equal((await nativePdfRes.json()).resume.basic.name, "李四");

  const mdRes = await handleResumeImport(
    makeImportRequest({
      provider: "openai",
      protocol: "responses",
      apiKey: "test-key",
      model: "gpt-5.6-luna",
      baseUrl: "https://api.openai.com/v1",
      format: "markdown",
      markdown: "# 李四\n高级产品经理\n邮箱：lisi@example.com",
    }),
    (async () =>
      Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: JSON.stringify(SAMPLE_RESUME) }],
          },
        ],
      })) as typeof fetch
  );
  assert.equal(mdRes.status, 200);
  assert.equal((await mdRes.json()).resume.basic.name, "李四");
});

// ---------------------------------------------------------------------------
// 4. Localized Error Messages (ZH & EN)
// ---------------------------------------------------------------------------

test("all new PDF worker and image import error codes resolve cleanly in zh and en locales", () => {
  const tZh = createTranslator("zh");
  const tEn = createTranslator("en");
  const codes = [
    "pdfWorkerError",
    "unsupportedImageFormat",
    "imageTooLarge",
    "tooManyImages",
    "emptyImage",
    "invalidImage",
    "imageTooSmall",
    "imageRequestTooLarge",
  ];

  const fallbackZh = tZh("dashboard.resumes.importDialog.importFailed");
  const fallbackEn = tEn("dashboard.resumes.importDialog.importFailed");

  for (const code of codes) {
    const zhMsg = pdfImportErrorMessage(new ResumeImportError(code), tZh);
    const enMsg = pdfImportErrorMessage(new ResumeImportError(code), tEn);
    assert.ok(zhMsg && zhMsg !== fallbackZh, `Missing zh error copy for ${code}`);
    assert.ok(enMsg && enMsg !== fallbackEn, `Missing en error copy for ${code}`);
  }

  // Non-ResumeImportError uses the caller's fallbackCode cleanly
  assert.equal(
    pdfImportErrorMessage(new Error("decode fail"), tZh, "invalidImage"),
    tZh("dashboard.resumes.importDialog.errors.invalidImage")
  );
});
