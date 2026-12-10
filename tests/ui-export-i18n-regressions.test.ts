import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import sharp from "sharp";
import * as resumeLayout from "@/utils/resumeLayout";
import { htmlToPlainText } from "@/lib/ai-assistant";
import { useAIAssistantStore } from "@/store/useAIAssistantStore";
import { useResumeStore, flushResumeCloudSave } from "@/store/useResumeStore";
import { initialResumeStateEn } from "@/config/initialResumeData";
import { Route as LocaleLayoutRoute } from "@/routes/$locale";

function collectLeafKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      out.push(...collectLeafKeys(value as Record<string, unknown>, path));
    } else {
      out.push(path);
    }
  }
  return out.sort();
}

test("Critical #11: resolveExportContainerWidthPx falls back to A4 width when preview is display:none", () => {
  const fn = (resumeLayout as Record<string, unknown>).resolveExportContainerWidthPx as
    | ((computedWidth: string) => number)
    | undefined;
  assert.equal(typeof fn, "function", "resolveExportContainerWidthPx must be exported");

  const expectedA4 = (210 * 96) / 25.4;
  assert.ok(Math.abs(fn!("100%") - expectedA4) < 0.5);
  assert.ok(Math.abs(fn!("auto") - expectedA4) < 0.5);
  assert.ok(Math.abs(fn!("36px") - expectedA4) < 0.5);
  assert.ok(Math.abs(fn!("0px") - expectedA4) < 0.5);
  assert.equal(fn!("793.7px"), 793.7);
});

test("Important #4: /$locale beforeLoad throws TanStack notFound for invalid locales such as /offerin", () => {
  const beforeLoad = (
    LocaleLayoutRoute as unknown as {
      options?: { beforeLoad?: (ctx: { params: { locale: string } }) => unknown };
    }
  ).options?.beforeLoad;
  assert.equal(typeof beforeLoad, "function");

  // Valid locales do not throw
  assert.doesNotThrow(() => beforeLoad!({ params: { locale: "zh" } }));
  assert.doesNotThrow(() => beforeLoad!({ params: { locale: "en" } }));

  // Invalid locales MUST throw a notFound object/error
  for (const bad of ["offerin", "foo", "en-US"]) {
    let thrown: unknown = null;
    try {
      beforeLoad!({ params: { locale: bad } });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown !== null, `expected /${bad} beforeLoad to throw notFound()`);
  }
});

test("Important #11: htmlToPlainText decodes link entities exactly once and preserves generics like vector<int>", () => {
  assert.equal(
    htmlToPlainText('<p>Implemented <a href="https://example.com">vector&lt;int&gt;</a> container</p>'),
    "Implemented [vector<int>](https://example.com/) container"
  );
  assert.equal(
    htmlToPlainText('<a href="https://example.com/?a=1&amp;b=2">a &amp;lt; b</a>'),
    "[a &lt; b](https://example.com/?a=1&b=2)"
  );
});

test("Important #11: useAIAssistantStore persists appliedTextById across drawer close/reopen and resets on context change", () => {
  const store = useAIAssistantStore.getState() as unknown as {
    appliedTextById?: Record<string, string>;
    setAppliedText?: (id: string, text: string) => void;
    closeAssistant: () => void;
    openAssistant: () => void;
    syncResumeContext: (id: string | null) => void;
    clearResult: () => void;
  };
  assert.equal(typeof store.setAppliedText, "function", "setAppliedText must live in useAIAssistantStore");

  store.syncResumeContext("resume-x");
  store.openAssistant();
  store.setAppliedText!("sug-1", "User tweaked bullet text");
  store.closeAssistant();
  store.openAssistant();

  const afterReopen = useAIAssistantStore.getState() as unknown as {
    appliedTextById: Record<string, string>;
  };
  assert.equal(afterReopen.appliedTextById["sug-1"], "User tweaked bullet text");

  store.clearResult();
  const afterClear = useAIAssistantStore.getState() as unknown as {
    appliedTextById: Record<string, string>;
  };
  assert.deepEqual(afterClear.appliedTextById, {});
});

test("Important #12: createResume applies template styles/color atomically in a single cloud POST without polluting undo history", async (t) => {
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  globalThis.window = globalThis as unknown as Window & typeof globalThis;
  t.after(() => {
    useResumeStore.getState().resetStore();
    globalThis.window = origWindow;
    globalThis.fetch = origFetch;
  });

  useResumeStore.getState().resetStore();
  const calls: Array<{ method: string; url: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ method: init?.method ?? "GET", url: String(input) });
    return Response.json(
      { resume: { id: "ok", updatedAt: "2026-01-01T00:00:00.000Z" } },
      { status: 201 }
    );
  }) as typeof fetch;

  const createResume = useResumeStore.getState().createResume as (
    templateId: string | null,
    isBlank?: boolean,
    options?: { themeColor?: string }
  ) => string;

  const id = createResume("modern", false, { themeColor: "#10b981" });
  await flushResumeCloudSave(id);

  const created = useResumeStore.getState().resumes[id];
  assert.equal(created.templateId, "modern");
  assert.equal(created.globalSettings?.themeColor, "#10b981");
  assert.equal(useResumeStore.getState().history[id]?.length ?? 0, 0, "undo stack must start clean");
  assert.equal(calls.length, 1, "creating from template must emit only one cloud POST");
  assert.equal(calls[0].method, "POST");
});

test("Important #12 + #13: manifest, absolute sitemap, responsive hero images, and branding/dead-code cleanup", async () => {
  // PWA manifest
  assert.equal(existsSync("public/manifest.webmanifest"), true, "public/manifest.webmanifest must exist");
  const manifest = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8")) as {
    name?: string;
    start_url?: string;
    icons?: unknown[];
  };
  assert.ok(manifest.name);
  assert.ok(manifest.start_url);
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);

  // Absolute sitemap URLs (Sitemaps 0.9)
  const sitemap = readFileSync("public/sitemap.xml", "utf8");
  const locs = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), (m) => m[1]);
  assert.ok(locs.length >= 2);
  for (const loc of locs) {
    assert.match(loc, /^https?:\/\//, `sitemap <loc> must be an absolute URL, got: ${loc}`);
  }

  // Responsive hero WebP variants actually have distinct resized widths
  const m640 = await sharp("src/assets/landing/editor-640.webp").metadata();
  const m1280 = await sharp("src/assets/landing/editor-1280.webp").metadata();
  const m2560 = await sharp("src/assets/landing/editor-2560.webp").metadata();
  assert.equal(m640.width, 640);
  assert.equal(m1280.width, 1280);
  assert.ok((m2560.width ?? 0) > 1280);

  // Removed third-party verification, dead assets, dead Next.js files, and dead routes
  for (const removed of [
    "public/baidu_verify_codeva-us6tyoiVto.html",
    "public/landing/xiaohongshu.jpg",
    "src/components/shared/ContactPopover.tsx",
    "src/components/home/client/MobileMenu.tsx",
    "src/routes/api/grammar.ts",
    "src/app/layout.tsx",
    "src/app/manifest.ts",
    "src/app/sitemap.ts",
    "src/app/api/proxy/image/route.ts",
    "src/middleware.ts",
  ]) {
    assert.equal(existsSync(removed), false, `${removed} should be removed`);
  }

  // docker-compose does not hardcode personal domain
  const compose = readFileSync("docker-compose.yml", "utf8");
  assert.equal(compose.includes("resume.liuxu.icu"), false);
});

test("Important #13 + Minor #6: i18n zh/en exact key parity, localized EN branding/wording, and EN initial fieldOrder", () => {
  const zh = JSON.parse(readFileSync("src/i18n/locales/zh.json", "utf8")) as Record<string, unknown>;
  const en = JSON.parse(readFileSync("src/i18n/locales/en.json", "utf8")) as Record<string, unknown>;

  const zhKeys = collectLeafKeys(zh);
  const enKeys = collectLeafKeys(en);
  const onlyZh = zhKeys.filter((k) => !enKeys.includes(k));
  const onlyEn = enKeys.filter((k) => !zhKeys.includes(k));
  assert.deepEqual(onlyZh, [], `Keys only in zh.json: ${onlyZh.join(", ")}`);
  assert.deepEqual(onlyEn, [], `Keys only in en.json: ${onlyEn.join(", ")}`);

  // Required keys exist
  assert.ok(enKeys.includes("photoConfig.upload.error"));
  assert.ok(enKeys.includes("auth.errors.passwordTooLong"));

  // EN branding and links localized
  const enRaw = readFileSync("src/i18n/locales/en.json", "utf8");
  assert.equal(enRaw.includes("Nam简历"), false, "en.json must localize Nam简历 to Nam Resume");
  assert.equal(enRaw.includes("google.cn/intl/zh-CN/chrome"), false);
  assert.equal(enRaw.includes("from your device"), false);

  const zhRaw = readFileSync("src/i18n/locales/zh.json", "utf8");
  assert.equal(zhRaw.includes("从设备中移除数据"), false);

  // English initial resume uses English basic field labels
  const labels = initialResumeStateEn.basic.fieldOrder.map((f) => f.label);
  assert.equal(labels.includes("姓名"), false, "English initial resume fieldOrder must not use Chinese labels");
  assert.ok(labels.includes("Name"));

  // Workspace AI descriptions must be updated at the right nesting path, with no misplaced/unused orca keys
  const zhAi = (zh.dashboard as Record<string, Record<string, Record<string, unknown>>>).settings.ai;
  const enAi = (en.dashboard as Record<string, Record<string, Record<string, unknown>>>).settings.ai;
  const zhWorkspace = zhAi.workspace as Record<string, string>;
  const enWorkspace = enAi.workspace as Record<string, string>;
  assert.equal(zhWorkspace.textDescription.includes("语法检查"), false);
  assert.equal(zhWorkspace.catalogDescription.includes("语法"), false);
  assert.equal(enWorkspace.textDescription.toLowerCase().includes("grammar"), false);
  assert.equal(enWorkspace.catalogDescription.toLowerCase().includes("grammar"), false);
  assert.equal("catalogDescription" in zhAi, false, "no misplaced dashboard.settings.ai.catalogDescription");
  assert.equal("textDescription" in zhAi, false, "no misplaced dashboard.settings.ai.textDescription");
  assert.equal("orca" in zhAi, false, "unused orca i18n keys should be removed");
  assert.equal("orca" in enAi, false, "unused orca i18n keys should be removed");

  // README files reflect Nam简历 / Nam Resume branding without upstream sponsor/referral banners
  for (const readmePath of ["README.md", "README.zh-CN.md"]) {
    const content = readFileSync(readmePath, "utf8");
    assert.equal(content.includes("offerin-banner"), false, `${readmePath} must not retain Offerin sponsor banner`);
    assert.equal(content.includes("rapidproxy-banner"), false, `${readmePath} must not retain Rapidproxy sponsor banner`);
    assert.equal(content.includes("orcarouter.ai/ref/"), false, `${readmePath} must not retain OrcaRouter referral link`);
  }
});
