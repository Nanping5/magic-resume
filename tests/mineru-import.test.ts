import test from "node:test";
import assert from "node:assert/strict";
import { crc32, deflateRawSync } from "node:zlib";
import {
  extractMarkdownFromZip,
  ZipExtractError,
} from "../src/lib/server/zip-extract";
import {
  extractMarkdownWithMinerU,
  loadMinerUConfig,
  MinerUError,
  resetMinerUWarningState,
  sanitizeExtractedMarkdown,
  sanitizeUrlForLog,
  type MinerUConfig,
} from "../src/lib/server/mineru";
import { readLimitedJson } from "../src/lib/server/ai-request";
import { buildNativePdfRequestBody } from "../src/lib/pdf-import-client";
import { validateResume } from "../src/lib/resume-import-schema";
import { handleResumeImport } from "../src/lib/server/resume-import";
import { getPublicOfficialAIStatus } from "../src/lib/server/official-ai";
import { MARKDOWN_IMPORT_PROMPT } from "../src/lib/resume-import-schema";

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n", "utf8");

const VALID_PNG_DATA_URL = `data:image/png;base64,${Buffer.from(PNG_BYTES).toString("base64")}`;
const VALID_JPEG_DATA_URL = `data:image/jpeg;base64,${Buffer.from(JPEG_BYTES).toString("base64")}`;
const VALID_PDF_DATA_URL = `data:application/pdf;base64,${PDF_BYTES.toString("base64")}`;

const SAMPLE_RESUME = {
  title: "后端工程师简历",
  basic: {
    name: "陈晨",
    title: "高级后端工程师",
    email: "chenchen@example.com",
    phone: "13800138000",
  },
  education: [
    {
      school: "上海交通大学",
      major: "软件工程",
      degree: "硕士",
      startDate: "2018-09",
      endDate: "2021-06",
      gpa: "3.9",
      description: [],
    },
  ],
  experience: [
    {
      company: "星云科技",
      position: "高级后端工程师",
      date: "2021-07 - 2025-06",
      details: ["负责高并发简历解析与存储架构优化，P99 延迟降低 60%"],
    },
  ],
  projects: [],
  publications: [],
  skills: ["TypeScript", "Go", "PostgreSQL"],
  selfEvaluation: ["注重系统稳定性与工程质量"],
  customSections: [],
};

/** Builds a valid ZIP buffer in memory supporting Stored (0) and Deflate (8) entries. */
function buildZip(
  entries: Array<{ name: string; content: Buffer | string; deflate?: boolean }>
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content, "utf8");
    const method = entry.deflate ? 8 : 0;
    const payload = entry.deflate ? deflateRawSync(rawBuf) : rawBuf;
    const checksum = crc32(rawBuf) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE(offset, 42);

    localParts.push(local, nameBuf, payload);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function makeTestMinerUConfig(overrides: Partial<MinerUConfig> = {}): MinerUConfig {
  return {
    enabled: true,
    apiKey: "test-mineru-secret-token",
    baseUrl: "https://mineru.net",
    modelVersion: "vlm",
    language: "ch",
    timeoutMs: 5_000,
    pollIntervalMs: 10,
    allowByok: true,
    ...overrides,
  };
}

function makeRequest(body: unknown) {
  return new Request("http://localhost/api/resume-import", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// 1. In-memory ZIP Extractor Tests
// ---------------------------------------------------------------------------

test("extractMarkdownFromZip extracts stored and deflated full.md and ignores unsafe paths", () => {
  const storedZip = buildZip([
    { name: "layout.json", content: "{}" },
    { name: "full.md", content: "\uFEFF# 陈晨\n高级后端工程师" },
  ]);
  const stored = extractMarkdownFromZip(storedZip);
  assert.equal(stored.fileName, "full.md");
  assert.equal(stored.markdown, "# 陈晨\n高级后端工程师");

  const deflatedZip = buildZip([
    { name: "__MACOSX/._full.md", content: "garbage", deflate: true },
    { name: "../traversal.md", content: "evil", deflate: true },
    { name: "nested/result/full.md", content: "# 张三\n## 工作经历\n- 架构研发", deflate: true },
  ]);
  const deflated = extractMarkdownFromZip(deflatedZip);
  assert.equal(deflated.fileName, "nested/result/full.md");
  assert.equal(deflated.markdown, "# 张三\n## 工作经历\n- 架构研发");

  // Fallback to largest .md when full.md is absent
  const fallbackZip = buildZip([
    { name: "short.md", content: "hi", deflate: true },
    { name: "resume_extracted.md", content: "# 完整简历内容\n教育经历与工作经历", deflate: true },
  ]);
  assert.equal(extractMarkdownFromZip(fallbackZip).fileName, "resume_extracted.md");
});

test("extractMarkdownFromZip recovers resume header/footer from layout.json discarded_blocks without page numbers or duplicates", () => {
  const layoutJson = {
    pdf_info: [
      {
        page_idx: 1,
        discarded_blocks: [
          {
            type: "header",
            lines: [{ spans: [{ content: "林知行" }] }], // duplicate across pages
          },
          {
            type: "footer",
            lines: [{ spans: [{ content: "Page 2 of 2" }] }],
          },
        ],
      },
      {
        page_idx: 0,
        discarded_blocks: [
          {
            type: "header",
            lines: [
              { spans: [{ content: "林知行" }] },
              { spans: [{ content: "高级后端工程师" }] },
              { spans: [{ content: "138-0013-8000 | lin@example.com" }] },
            ],
          },
          {
            type: "page_number",
            lines: [{ spans: [{ content: "1" }] }],
          },
          {
            type: "footer",
            lines: [
              { spans: [{ content: "第 1 页 / 共 2 页" }] },
              { spans: [{ content: "GitHub: https://github.com/linzhixing" }] },
            ],
          },
        ],
      },
    ],
  };

  const zipWithDiscardedHeader = buildZip([
    { name: "full.md", content: "## 教育背景\n复旦大学 计算机科学", deflate: true },
    { name: "layout.json", content: JSON.stringify(layoutJson), deflate: true },
  ]);

  const extracted = extractMarkdownFromZip(zipWithDiscardedHeader);
  assert.equal(
    extracted.markdown,
    [
      "林知行\n高级后端工程师\n138-0013-8000 | lin@example.com",
      "## 教育背景\n复旦大学 计算机科学",
      "GitHub: https://github.com/linzhixing",
    ].join("\n\n")
  );

  // Corrupt layout.json must not fail valid full.md extraction
  const corruptLayoutZip = buildZip([
    { name: "full.md", content: "# 陈晨\n后端工程师", deflate: true },
    { name: "layout.json", content: "{corrupt json", deflate: true },
  ]);
  assert.equal(extractMarkdownFromZip(corruptLayoutZip).markdown, "# 陈晨\n后端工程师");
});

test("extractMarkdownFromZip rejects corrupt ZIPs, missing markdown, and ZIP bombs", () => {
  assert.throws(
    () => extractMarkdownFromZip(Buffer.from("not a zip")),
    (err: unknown) => err instanceof ZipExtractError && err.reason === "invalid_zip"
  );

  const noMdZip = buildZip([{ name: "layout.json", content: "{}" }]);
  assert.throws(
    () => extractMarkdownFromZip(noMdZip),
    (err: unknown) => err instanceof ZipExtractError && err.reason === "markdown_not_found"
  );

  // Highly compressible payload exceeding maxOutputBytes must be rejected before blowing memory
  const bigMarkdown = "A".repeat(100_000);
  const bombZip = buildZip([{ name: "full.md", content: bigMarkdown, deflate: true }]);
  assert.throws(
    () => extractMarkdownFromZip(bombZip, { maxOutputBytes: 4096 }),
    (err: unknown) => err instanceof ZipExtractError && err.reason === "entry_too_large"
  );

  // Forged small uncompressedSize header (16 bytes) hiding a 100 KB deflated stream must still
  // trigger inflateRawSync's maxOutputLength guard (ERR_BUFFER_TOO_LARGE -> entry_too_large).
  const forgedBombZip = Buffer.from(bombZip);
  const nameLen = forgedBombZip.readUInt16LE(26);
  // Patch local file header uncompressedSize (offset 22)
  forgedBombZip.writeUInt32LE(16, 22);
  // Patch central directory header uncompressedSize (localHeader(30) + nameLen + compressedSize + 24)
  const compressedSize = forgedBombZip.readUInt32LE(18);
  const cdOffset = 30 + nameLen + compressedSize;
  assert.equal(forgedBombZip.readUInt32LE(cdOffset), 0x02014b50);
  forgedBombZip.writeUInt32LE(16, cdOffset + 24);
  assert.throws(
    () => extractMarkdownFromZip(forgedBombZip, { maxOutputBytes: 4096 }),
    (err: unknown) => err instanceof ZipExtractError && err.reason === "entry_too_large"
  );
});

// ---------------------------------------------------------------------------
// 2. MinerU Configuration, Security & Public Status Hygiene
// ---------------------------------------------------------------------------

test("loadMinerUConfig requires explicit MINERU_ENABLED=true and valid API key, and status never leaks secrets", () => {
  const saved = {
    MINERU_ENABLED: process.env.MINERU_ENABLED,
    MINERU_API_KEY: process.env.MINERU_API_KEY,
    MINERU_BASE_URL: process.env.MINERU_BASE_URL,
    MINERU_MODEL_VERSION: process.env.MINERU_MODEL_VERSION,
    MINERU_TIMEOUT_MS: process.env.MINERU_TIMEOUT_MS,
  };

  try {
    resetMinerUWarningState();
    delete process.env.MINERU_ENABLED;
    delete process.env.MINERU_API_KEY;
    assert.equal(loadMinerUConfig().enabled, false);
    assert.equal(getPublicOfficialAIStatus().mineruEnabled, false);

    // Enabled without key stays safely disabled
    process.env.MINERU_ENABLED = "true";
    process.env.MINERU_API_KEY = "   ";
    assert.equal(loadMinerUConfig().enabled, false);

    // Enabled with newline in key stays disabled
    process.env.MINERU_API_KEY = "bad\nkey";
    assert.equal(loadMinerUConfig().enabled, false);

    // Valid config enables cleanly and status exposes only boolean flag
    process.env.MINERU_API_KEY = "super-secret-mineru-token";
    process.env.MINERU_BASE_URL = "https://mineru.net/";
    process.env.MINERU_MODEL_VERSION = "pipeline";
    process.env.MINERU_TIMEOUT_MS = "15000";
    const cfg = loadMinerUConfig();
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.baseUrl, "https://mineru.net");
    assert.equal(cfg.modelVersion, "pipeline");
    assert.equal(cfg.timeoutMs, 15000);

    const publicStatus = getPublicOfficialAIStatus();
    assert.equal(publicStatus.mineruEnabled, true);
    assert.equal(JSON.stringify(publicStatus).includes("super-secret-mineru-token"), false);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetMinerUWarningState();
  }
});

test("sanitizeUrlForLog strips OSS presigned query parameters and blocks SSRF upload/download URLs", async () => {
  assert.equal(
    sanitizeUrlForLog(
      "https://mineru.oss-cn-shanghai.aliyuncs.com/upload/a.pdf?OSSAccessKeyId=AKIA123&Signature=secret"
    ),
    "https://mineru.oss-cn-shanghai.aliyuncs.com/upload/a.pdf"
  );

  // SSRF attempt returned as presigned OSS URL must be blocked before PUT
  await assert.rejects(
    () =>
      extractMarkdownWithMinerU([{ name: "resume.pdf", data: PDF_BYTES }], {
        config: makeTestMinerUConfig(),
        fetcher: (async (url) => {
          if (String(url).includes("/api/v4/file-urls/batch")) {
            return Response.json({
              code: 0,
              msg: "ok",
              data: {
                batch_id: "batch-ssrf",
                file_urls: ["http://169.254.169.254/latest/meta-data/"],
              },
            });
          }
          throw new Error("Should never fetch blocked metadata IP");
        }) as typeof fetch,
      }),
    (err: unknown) => err instanceof MinerUError && err.reason === "invalid_config"
  );
});

// ---------------------------------------------------------------------------
// 3. MinerU End-to-End Flow: Presign -> OSS PUT (no Content-Type) -> Poll -> ZIP
// ---------------------------------------------------------------------------

test("extractMarkdownWithMinerU executes v4 batch flow, omits OSS Content-Type, sanitizes PII filenames, and retries transient 503", async () => {
  const zip1 = buildZip([
    { name: "full.md", content: "# 陈晨\n高级后端工程师\n邮箱: chenchen@example.com", deflate: true },
  ]);
  const zip2 = buildZip([
    { name: "full.md", content: "## 工作经历\n- 星云科技 (2021-2025): 负责核心后端架构", deflate: true },
  ]);

  let batchCalls = 0;
  let pollCalls = 0;
  let capturedBatchBody: any = null;
  const ossHeadersSeen: Array<Record<string, string>> = [];

  const mockFetcher = (async (url: string | URL, init?: RequestInit) => {
    const target = String(url);
    if (target.endsWith("/api/v4/file-urls/batch")) {
      batchCalls += 1;
      if (batchCalls === 1) {
        return new Response("temporary unavailable", { status: 503 });
      }
      capturedBatchBody = JSON.parse(String(init?.body));
      assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer test-mineru-secret-token");
      return Response.json({
        code: 0,
        msg: "ok",
        data: {
          batch_id: "batch-001",
          file_urls: [
            "https://mineru.oss-cn-shanghai.aliyuncs.com/upload/0.png?Signature=abc",
            "https://mineru.oss-cn-shanghai.aliyuncs.com/upload/1.jpg?Signature=def",
          ],
        },
      });
    }
    if (target.startsWith("https://mineru.oss-cn-shanghai.aliyuncs.com/upload/")) {
      assert.equal(init?.method, "PUT");
      const headers = new Headers(init?.headers);
      ossHeadersSeen.push(Object.fromEntries(headers.entries()));
      assert.equal(headers.has("content-type"), false, "OSS PUT must not send Content-Type");
      assert.equal(headers.has("authorization"), false, "OSS PUT must not leak MinerU Bearer token");
      return new Response("", { status: 200 });
    }
    if (target.endsWith("/api/v4/extract-results/batch/batch-001")) {
      pollCalls += 1;
      if (pollCalls === 1) {
        return Response.json({
          code: 0,
          msg: "ok",
          data: {
            batch_id: "batch-001",
            extract_result: [
              { file_name: "resume-1.png", data_id: "r0", state: "running" },
              { file_name: "resume-2.jpg", data_id: "r1", state: "pending" },
            ],
          },
        });
      }
      // Return items out-of-order to verify data_id preserves original page ordering
      return Response.json({
        code: 0,
        msg: "ok",
        data: {
          batch_id: "batch-001",
          extract_result: [
            {
              file_name: "resume-2.jpg",
              data_id: "r1",
              state: "done",
              full_zip_url: "https://cdn-mineru.openxlab.org.cn/out/1.zip",
            },
            {
              file_name: "resume-1.png",
              data_id: "r0",
              state: "done",
              full_zip_url: "https://cdn-mineru.openxlab.org.cn/out/0.zip",
            },
          ],
        },
      });
    }
    if (target === "https://cdn-mineru.openxlab.org.cn/out/0.zip") {
      return new Response(new Uint8Array(zip1), { status: 200 });
    }
    if (target === "https://cdn-mineru.openxlab.org.cn/out/1.zip") {
      return new Response(new Uint8Array(zip2), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${target}`);
  }) as typeof fetch;

  const result = await extractMarkdownWithMinerU(
    [
      { name: "陈晨_13800138000_个人简历.png", data: Buffer.from(PNG_BYTES), isOcr: true },
      { name: "第二页.jpeg", data: Buffer.from(JPEG_BYTES), isOcr: true },
    ],
    { config: makeTestMinerUConfig(), fetcher: mockFetcher }
  );

  assert.equal(batchCalls, 2);
  assert.equal(pollCalls, 2);
  assert.equal(ossHeadersSeen.length, 2);
  assert.deepEqual(
    capturedBatchBody.files.map((f: any) => f.name),
    ["resume-1.png", "resume-2.jpg"],
    "PII filenames must be sanitized before uploading to MinerU"
  );
  assert.equal(result.batchId, "batch-001");
  assert.equal(result.fileCount, 2);
  assert.ok(result.markdown.indexOf("# 陈晨") < result.markdown.indexOf("## 工作经历"));
});

// ---------------------------------------------------------------------------
// 4. handleResumeImport Primary MinerU + Seamless Fallback Integration Tests
// ---------------------------------------------------------------------------

function makeMinerUMockFetcher(markdown: string) {
  const zip = buildZip([{ name: "full.md", content: markdown, deflate: true }]);
  return (async (url: string | URL) => {
    const target = String(url);
    if (target.endsWith("/api/v4/file-urls/batch")) {
      return Response.json({
        code: 0,
        msg: "ok",
        data: {
          batch_id: "b-ok",
          file_urls: ["https://mineru.oss-cn-shanghai.aliyuncs.com/upload/0.pdf"],
        },
      });
    }
    if (target.startsWith("https://mineru.oss-cn-shanghai.aliyuncs.com/")) {
      return new Response("", { status: 200 });
    }
    if (target.includes("/api/v4/extract-results/batch/")) {
      return Response.json({
        code: 0,
        msg: "ok",
        data: {
          batch_id: "b-ok",
          extract_result: [
            {
              file_name: "resume-1.pdf",
              data_id: "r0",
              state: "done",
              full_zip_url: "https://cdn-mineru.openxlab.org.cn/out/ok.zip",
            },
          ],
        },
      });
    }
    if (target === "https://cdn-mineru.openxlab.org.cn/out/ok.zip") {
      return new Response(new Uint8Array(zip), { status: 200 });
    }
    throw new Error(`Unexpected MinerU URL: ${target}`);
  }) as typeof fetch;
}

test("handleResumeImport: PDF import uses MinerU primary path and sends text-only Markdown to LLM", async () => {
  let llmBody: any = null;
  const response = await handleResumeImport(
    makeRequest({
      provider: "qwen",
      protocol: "chat-completions",
      apiKey: "test-key",
      model: "qwen3.8-max",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      format: "pdf",
      pdfData: VALID_PDF_DATA_URL,
      fileName: "resume.pdf",
      preferMineru: true,
    }),
    (async (_url, init) => {
      llmBody = JSON.parse(String(init?.body));
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify(SAMPLE_RESUME) },
          },
        ],
      });
    }) as typeof fetch,
    {
      mineruConfig: makeTestMinerUConfig(),
      mineruFetcher: makeMinerUMockFetcher("# 陈晨\n高级后端工程师\n星云科技 2021-2025"),
    }
  );

  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.resume.basic.name, "陈晨");
  assert.equal(data.meta.engine, "mineru");
  assert.equal(data.meta.fallbackUsed, false);
  // Stage 2 LLM must receive plain text Markdown (not image_url array)
  assert.equal(llmBody.messages[0].content, MARKDOWN_IMPORT_PROMPT);
  assert.equal(typeof llmBody.messages[1].content, "string");
  assert.ok(llmBody.messages[1].content.includes("陈晨"));
});

test("handleResumeImport: image-only PDF model returns mineruFallbackRequired when MinerU fails so client falls back to PDF.js", async () => {
  const failingMinerU = (async () =>
    Response.json({ code: "A0202", msg: "invalid token" })) as typeof fetch;

  const res = await handleResumeImport(
    makeRequest({
      provider: "qwen",
      protocol: "chat-completions",
      apiKey: "test-key",
      model: "qwen3.8-max",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      format: "pdf",
      pdfData: VALID_PDF_DATA_URL,
      fileName: "resume.pdf",
      preferMineru: true,
    }),
    (async () => {
      throw new Error("LLM should not be called before client renders fallback images");
    }) as typeof fetch,
    {
      mineruConfig: makeTestMinerUConfig(),
      mineruFetcher: failingMinerU,
    }
  );

  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.code, "mineruFallbackRequired");
  assert.equal(body.fallbackReason, "auth_failed");

  // Client retries with rendered images and skipMineru=true -> bypasses MinerU directly to legacy Vision LLM
  let mineruCalledOnRetry = false;
  const retryRes = await handleResumeImport(
    makeRequest({
      provider: "qwen",
      protocol: "chat-completions",
      apiKey: "test-key",
      model: "qwen3.8-max",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      images: [VALID_PNG_DATA_URL],
      skipMineru: true,
    }),
    (async (_url, init) => {
      const llmBody = JSON.parse(String(init?.body));
      assert.ok(Array.isArray(llmBody.messages[1].content));
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(SAMPLE_RESUME) } }],
      });
    }) as typeof fetch,
    {
      mineruConfig: makeTestMinerUConfig(),
      mineruFetcher: (async () => {
        mineruCalledOnRetry = true;
        throw new Error("should not call MinerU when skipMineru=true");
      }) as typeof fetch,
    }
  );
  assert.equal(mineruCalledOnRetry, false);
  assert.equal(retryRes.status, 200);
  assert.equal((await retryRes.json()).resume.basic.name, "陈晨");
});

test("handleResumeImport: native PDF model falls back seamlessly in-request when MinerU fails", async () => {
  let fallbackUsedInputFile = false;
  const failingMinerU = (async (url: string | URL) => {
    const target = String(url);
    if (target.endsWith("/api/v4/file-urls/batch")) {
      return Response.json({
        code: 0,
        msg: "ok",
        data: {
          batch_id: "b-fail",
          file_urls: ["https://mineru.oss-cn-shanghai.aliyuncs.com/upload/0.pdf"],
        },
      });
    }
    if (target.startsWith("https://mineru.oss-cn-shanghai.aliyuncs.com/")) {
      return new Response("", { status: 200 });
    }
    return Response.json({
      code: 0,
      msg: "ok",
      data: {
        batch_id: "b-fail",
        extract_result: [
          { file_name: "resume-1.pdf", data_id: "r0", state: "failed", err_msg: "parse error" },
        ],
      },
    });
  }) as typeof fetch;

  const res = await handleResumeImport(
    makeRequest({
      provider: "openai",
      protocol: "responses",
      apiKey: "test-key",
      model: "gpt-5.6-luna",
      baseUrl: "https://api.openai.com/v1",
      format: "pdf",
      pdfData: VALID_PDF_DATA_URL,
      fileName: "resume.pdf",
      preferMineru: true,
    }),
    (async (_url, init) => {
      const llmBody = JSON.parse(String(init?.body));
      fallbackUsedInputFile = llmBody.input[0].content.some((p: any) => p.type === "input_file");
      return Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: JSON.stringify(SAMPLE_RESUME) }],
          },
        ],
      });
    }) as typeof fetch,
    {
      mineruConfig: makeTestMinerUConfig(),
      mineruFetcher: failingMinerU,
    }
  );

  assert.equal(res.status, 200);
  assert.equal(fallbackUsedInputFile, true);
  const data = await res.json();
  assert.equal(data.resume.basic.name, "陈晨");
  assert.equal(data.meta.engine, "legacy");
  assert.equal(data.meta.fallbackUsed, true);
  assert.equal(data.meta.fallbackReason, "extract_failed");
});

test("handleResumeImport: image resume falls back automatically when MinerU times out, returns empty markdown, or Stage 2 returns emptyOutput", async () => {
  // Case A: MinerU timeout -> falls back to Vision LLM in same request
  const hangingMinerU = (async (_url, init) => {
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("Aborted", "AbortError"))
      );
    });
  }) as typeof fetch;

  const timeoutRes = await handleResumeImport(
    makeRequest({
      provider: "openai",
      protocol: "responses",
      apiKey: "test-key",
      model: "gpt-5.6-luna",
      baseUrl: "https://api.openai.com/v1",
      format: "image",
      images: [VALID_PNG_DATA_URL],
    }),
    (async (_url, init) => {
      const llmBody = JSON.parse(String(init?.body));
      assert.ok(llmBody.input[0].content.some((p: any) => p.type === "input_image"));
      return Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: JSON.stringify(SAMPLE_RESUME) }],
          },
        ],
      });
    }) as typeof fetch,
    {
      mineruConfig: makeTestMinerUConfig({ timeoutMs: 250, pollIntervalMs: 10 }),
      mineruFetcher: hangingMinerU,
    }
  );

  assert.equal(timeoutRes.status, 200);
  const timeoutData = await timeoutRes.json();
  assert.equal(timeoutData.resume.basic.name, "陈晨");
  assert.equal(timeoutData.meta.engine, "legacy");
  assert.equal(timeoutData.meta.fallbackUsed, true);
  assert.equal(timeoutData.meta.fallbackReason, "timeout");

  // Case B: MinerU succeeds with sparse text -> Stage 2 returns emptyOutput -> automatically falls back to Vision LLM
  let llmCallCount = 0;
  const stage2FallbackRes = await handleResumeImport(
    makeRequest({
      provider: "openai",
      protocol: "responses",
      apiKey: "test-key",
      model: "gpt-5.6-luna",
      baseUrl: "https://api.openai.com/v1",
      format: "image",
      images: [VALID_PNG_DATA_URL],
    }),
    (async (_url, init) => {
      llmCallCount += 1;
      const llmBody = JSON.parse(String(init?.body));
      if (llmCallCount === 1) {
        // First call is text-only structuring from MinerU markdown -> simulate empty extraction
        assert.equal(llmBody.instructions, MARKDOWN_IMPORT_PROMPT);
        return Response.json({
          status: "completed",
          output: [{ type: "message", content: [{ type: "output_text", text: "{}" }] }],
        });
      }
      // Second call must be legacy Vision LLM fallback with input_image
      assert.ok(llmBody.input[0].content.some((p: any) => p.type === "input_image"));
      return Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: JSON.stringify(SAMPLE_RESUME) }],
          },
        ],
      });
    }) as typeof fetch,
    {
      mineruConfig: makeTestMinerUConfig(),
      mineruFetcher: makeMinerUMockFetcher("some decorative header watermark text"),
    }
  );

  assert.equal(llmCallCount, 2);
  assert.equal(stage2FallbackRes.status, 200);
  const stage2Data = await stage2FallbackRes.json();
  assert.equal(stage2Data.meta.engine, "legacy");
  assert.equal(stage2Data.meta.fallbackUsed, true);
  assert.equal(stage2Data.meta.fallbackReason, "llm_emptyOutput");
});

test("handleResumeImport: vision connectivity test (test=true) and Markdown import never invoke MinerU", async () => {
  let mineruInvoked = false;
  const forbiddenMinerU = (async () => {
    mineruInvoked = true;
    throw new Error("MinerU must not be called for test=true or markdown format");
  }) as typeof fetch;

  const visionTestRes = await handleResumeImport(
    makeRequest({
      provider: "qwen",
      protocol: "chat-completions",
      apiKey: "test-key",
      model: "qwen3.8-max",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      images: [VALID_PNG_DATA_URL],
      test: true,
    }),
    (async () =>
      Response.json({
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ code: "4281" }) } }],
      })) as typeof fetch,
    { mineruConfig: makeTestMinerUConfig(), mineruFetcher: forbiddenMinerU }
  );
  assert.equal(visionTestRes.status, 200);
  assert.equal((await visionTestRes.json()).code, "4281");
  assert.equal(mineruInvoked, false);

  const mdRes = await handleResumeImport(
    makeRequest({
      provider: "qwen",
      protocol: "chat-completions",
      apiKey: "test-key",
      model: "qwen3.8-max",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      format: "markdown",
      markdown: "# 陈晨\n高级后端工程师",
    }),
    (async () =>
      Response.json({
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(SAMPLE_RESUME) } }],
      })) as typeof fetch,
    { mineruConfig: makeTestMinerUConfig(), mineruFetcher: forbiddenMinerU }
  );
  assert.equal(mdRes.status, 200);
  assert.equal((await mdRes.json()).resume.basic.name, "陈晨");
  assert.equal(mineruInvoked, false);
});

test("performance optimizations: empty-alt image stripping, DeepSeek Stage 2 thinking disabled, sparse JSON normalization, and bounded JSON reader", async () => {
  const cleaned = sanitizeExtractedMarkdown(
    "# 林知行\n![](images/empty.jpg)\n![证书](images/cert.jpg)\n工作经历"
  );
  assert.equal(cleaned.includes("images/empty.jpg"), false);
  assert.equal(cleaned.includes("![证书](images/cert.jpg)"), true);

  // DeepSeek Stage 2 structuring disables thinking and validateResume populates omitted empty fields
  let capturedBody: any = null;
  const dsRes = await handleResumeImport(
    makeRequest({
      provider: "deepseek",
      protocol: "chat-completions",
      apiKey: "ds-test-key",
      model: "deepseek-flash",
      baseUrl: "https://api.deepseek.com/v1",
      format: "pdf",
      pdfData: VALID_PDF_DATA_URL,
      fileName: "resume.pdf",
      preferMineru: true,
    }),
    (async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body));
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                basic: { name: "宋哈娜", phone: "13800138000" },
                experience: [{ company: "字节跳动", position: "高级前端工程师" }],
              }),
            },
          },
        ],
      });
    }) as typeof fetch,
    {
      mineruConfig: makeTestMinerUConfig(),
      mineruFetcher: makeMinerUMockFetcher("宋哈娜\n字节跳动 高级前端工程师"),
    }
  );
  assert.equal(dsRes.status, 200);
  assert.deepEqual(capturedBody.thinking, { type: "disabled" });
  const dsData = await dsRes.json();
  assert.equal(dsData.resume.basic.name, "宋哈娜");
  assert.deepEqual(dsData.resume.publications, []);
  assert.deepEqual(dsData.resume.customSections, []);
  assert.equal(dsData.resume.basic.email, "");

  // Sparse validateResume output matches full empty-placeholder output identically
  assert.deepEqual(
    validateResume({ basic: { name: "宋哈娜" } }).resume,
    validateResume({
      title: "",
      basic: {
        name: "宋哈娜",
        title: "",
        email: "",
        phone: "",
        location: "",
        employementStatus: "",
        birthDate: "",
        customFields: [],
      },
      education: [],
      experience: [],
      projects: [],
      publications: [],
      skills: [],
      selfEvaluation: [],
      customSections: [],
    }).resume
  );

  // buildNativePdfRequestBody produces valid prebuilt JSON with normalized PDF data URL
  const prebuilt = buildNativePdfRequestBody(
    {
      provider: "deepseek",
      protocol: "chat-completions",
      apiKey: "ds-key",
      model: "deepseek-flash",
      baseUrl: "https://api.deepseek.com/v1",
    },
    `data:application/octet-stream;base64,${PDF_BYTES.toString("base64")}`,
    "cv.pdf",
    { preferMineru: true }
  );
  assert.ok(prebuilt);
  const parsedPrebuilt = JSON.parse(prebuilt);
  assert.equal(parsedPrebuilt.preferMineru, true);
  assert.ok(parsedPrebuilt.pdfData.startsWith("data:application/pdf;base64,"));

  // readLimitedJson rejects oversized declared content-length before draining stream
  await assert.rejects(
    () =>
      readLimitedJson(
        new Request("http://localhost/api/resume-import", {
          method: "POST",
          headers: { "content-length": "99999999" },
          body: "{}",
        }),
        1024
      ),
    (err: unknown) => (err as any)?.code === "requestTooLarge"
  );
});
