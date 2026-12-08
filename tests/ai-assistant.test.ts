import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBatchResumePatch,
  buildResumePatchForSuggestion,
  extractEditableResumeUnits,
  hasAnalyzableResumeContent,
  htmlToPlainText,
  normalizeAssistantValue,
  toAppliedPlainText,
} from "../src/lib/ai-assistant";
import {
  dismissSidebarGuide,
  shouldShowSidebarGuide,
  type MinimalStorage,
} from "../src/lib/sidebar-guide";
import { handleAIAssistantRequest } from "../src/lib/server/ai-assistant";
import {
  buildAssistantSystemPrompt,
  getSkillsForMode,
} from "../src/lib/server/resume-skills";
import { blankResumeState, initialResumeState } from "../src/config/initialResumeData";
import type { ResumeData } from "../src/types/resume";

function makeSampleResume(): ResumeData {
  return {
    ...initialResumeState,
    id: "resume-test-1",
    title: "测试简历",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    templateId: "classic",
    basic: {
      ...initialResumeState.basic,
      name: "刘旭",
      title: "Golang后端开发",
      email: "liuxu@example.com",
    },
    skillContent:
      "<ul><li><p>编程语言：Go、Python</p></li><li><p>数据库：MySQL、Redis</p></li></ul>",
    experience: [
      {
        id: "exp-1",
        company: "示例科技",
        position: "后端工程师",
        date: "2024/01 - 2025/12",
        details: "<ul><li><p>负责订单系统开发和维护</p></li></ul>",
        visible: true,
        logo: "https://example.com/logo.png",
      },
    ],
    projects: [
      {
        id: "proj-1",
        name: "GoNexusAI",
        role: "后端开发",
        date: "2026/02 - 2026/04",
        description: "<ul><li><p>参与 AI 服务平台的微服务开发</p></li></ul>",
        visible: true,
        link: "https://example.com/project",
      },
    ],
    education: [
      {
        id: "edu-1",
        school: "示例大学",
        major: "计算机科学",
        degree: "本科",
        startDate: "2020/09",
        endDate: "2024/06",
        gpa: "3.8/4.0",
        description: "<p>主修分布式系统与数据库</p>",
        visible: true,
      },
    ],
    customData: {
      custom1: [
        {
          id: "citem-1",
          title: "开源贡献",
          subtitle: "核心维护者",
          dateRange: "2025",
          description: "<p>提交多个性能优化 PR</p>",
          visible: true,
        },
      ],
    },
  };
}

function makeMemoryStorage(): MinimalStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

test("extractEditableResumeUnits detects content accurately and identifies empty resumes", () => {
  const empty: ResumeData = {
    ...blankResumeState,
    id: "empty-1",
    title: "空白简历",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    templateId: "classic",
    basic: {
      ...blankResumeState.basic,
      title: "",
    },
    skillContent: "",
    selfEvaluationContent: "",
    experience: [],
    projects: [],
    education: [],
    customData: {},
  };

  assert.equal(hasAnalyzableResumeContent(empty), false);
  assert.deepEqual(extractEditableResumeUnits(empty), []);

  const resume = makeSampleResume();
  assert.equal(hasAnalyzableResumeContent(resume), true);
  const units = extractEditableResumeUnits(resume);
  const targetIds = units.map((u) => u.targetId);

  assert.ok(targetIds.includes("basic:title"));
  assert.ok(targetIds.includes("skillContent"));
  assert.ok(targetIds.includes("experience:exp-1:details"));
  assert.ok(targetIds.includes("projects:proj-1:description"));
  assert.ok(targetIds.includes("education:edu-1:description"));
  assert.ok(targetIds.includes("customData:custom1:citem-1:description"));
});

test("htmlToPlainText and normalizeAssistantValue escape unsafe HTML and format bullets cleanly", () => {
  const plain = htmlToPlainText(
    "<ul><li><p>使用 Go &amp; Redis 构建缓存</p></li><li><p>提升吞吐量 40%</p></li></ul>"
  );
  assert.equal(plain, "- 使用 Go & Redis 构建缓存\n- 提升吞吐量 40%");

  const safeHtml = normalizeAssistantValue(
    "- **核心架构**：引入 gRPC + Redis 缓存，<script>alert(1)</script>\n- 将 P99 延迟降低 [约 35%]",
    "html"
  );
  assert.ok(!safeHtml.includes("<script>"));
  assert.ok(safeHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(safeHtml.includes("<strong>核心架构</strong>"));
  assert.ok(safeHtml.startsWith("<ul><li><p>"));

  const safeText = normalizeAssistantValue("- **高级 Go 后端工程师**\n补充行", "text");
  assert.equal(safeText, "高级 Go 后端工程师 补充行");
});

test("buildResumePatchForSuggestion and buildBatchResumePatch preserve all untouched resume fields", () => {
  const resume = makeSampleResume();

  const singlePatch = buildResumePatchForSuggestion(resume, {
    targetId: "experience:exp-1:details",
    fieldType: "html",
    suggestedText: "- 主导订单核心服务重构，将峰值吞吐量提升 [X%]",
  });

  assert.ok(singlePatch?.experience);
  assert.equal(singlePatch.experience[0].id, "exp-1");
  assert.equal(singlePatch.experience[0].company, "示例科技");
  assert.equal(singlePatch.experience[0].date, "2024/01 - 2025/12");
  assert.equal(singlePatch.experience[0].logo, "https://example.com/logo.png");
  assert.ok(singlePatch.experience[0].details.includes("主导订单核心服务重构"));

  // Manual override text takes precedence
  const manualPatch = buildResumePatchForSuggestion(
    resume,
    {
      targetId: "basic:title",
      fieldType: "text",
      suggestedText: "AI 推荐职位",
    },
    "高级 Golang / AI 后端工程师"
  );
  assert.equal(manualPatch?.basic?.title, "高级 Golang / AI 后端工程师");
  assert.equal(manualPatch?.basic?.email, "liuxu@example.com");

  // Batch patch applies multiple suggestions atomically including two fields on same experience item
  const { patch, appliedIds } = buildBatchResumePatch(resume, [
    {
      id: "s1",
      targetId: "experience:exp-1:position",
      fieldType: "text",
      suggestedText: "高级后端工程师",
    },
    {
      id: "s2",
      targetId: "experience:exp-1:details",
      fieldType: "html",
      suggestedText: "- 重构分布式订单链路，支持高并发交易",
    },
    {
      id: "s3",
      targetId: "projects:proj-1:description",
      fieldType: "html",
      suggestedText: "- 基于 Go 与 gRPC 设计 AI 应用服务平台",
    },
    {
      id: "s4-missing",
      targetId: "experience:non-existent:details",
      fieldType: "html",
      suggestedText: "- 不存在的目标",
    },
  ]);

  assert.deepEqual(appliedIds, ["s1", "s2", "s3"]);
  assert.equal(patch.experience?.[0].position, "高级后端工程师");
  assert.ok(patch.experience?.[0].details.includes("重构分布式订单链路"));
  assert.equal(patch.experience?.[0].logo, "https://example.com/logo.png");
  assert.equal(patch.projects?.[0].link, "https://example.com/project");
  assert.ok(patch.projects?.[0].description.includes("基于 Go 与 gRPC"));
});

test("ResumeSkills prompts map verified skills to each assistant mode", () => {
  assert.deepEqual(
    getSkillsForMode("quick-optimize").map((s) => s.id),
    ["resume-bullet-writer", "tech-resume-optimizer"]
  );
  assert.deepEqual(
    getSkillsForMode("jd-tailor").map((s) => s.id),
    ["resume-tailor", "resume-ats-optimizer"]
  );
  assert.deepEqual(
    getSkillsForMode("quantify").map((s) => s.id),
    ["resume-quantifier", "resume-bullet-writer"]
  );

  const jdPrompt = buildAssistantSystemPrompt("jd-tailor", "zh");
  assert.ok(jdPrompt.includes("resume-tailor"));
  assert.ok(jdPrompt.includes("resume-ats-optimizer"));
  assert.ok(jdPrompt.includes("NEVER fabricating"));
});

test("handleAIAssistantRequest validates edge cases (empty resume, missing JD, missing custom instruction)", async () => {
  const connection = {
    provider: "openai",
    protocol: "chat-completions",
    apiKey: "sk-test-key",
    model: "gpt-4o-mini",
    baseUrl: "https://api.openai.com/v1",
  };

  const emptyResp = await handleAIAssistantRequest(
    new Request("http://localhost/api/ai-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        connection,
        mode: "quick-optimize",
        units: [],
      }),
    })
  );
  assert.equal(emptyResp.status, 400);
  const emptyBody = (await emptyResp.json()) as { code: string };
  assert.equal(emptyBody.code, "emptyResume");

  const missingJdResp = await handleAIAssistantRequest(
    new Request("http://localhost/api/ai-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        connection,
        mode: "jd-tailor",
        units: [
          {
            targetId: "skillContent",
            sectionId: "skills",
            sectionLabel: "专业技能",
            itemLabel: "专业技能",
            fieldType: "html",
            plainText: "Go, MySQL",
          },
        ],
        jobDescription: "   ",
      }),
    })
  );
  assert.equal(missingJdResp.status, 400);
  assert.equal(((await missingJdResp.json()) as { code: string }).code, "jdRequired");

  const missingCustomResp = await handleAIAssistantRequest(
    new Request("http://localhost/api/ai-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        connection,
        mode: "custom",
        units: [
          {
            targetId: "skillContent",
            sectionId: "skills",
            sectionLabel: "专业技能",
            itemLabel: "专业技能",
            fieldType: "html",
            plainText: "Go, MySQL",
          },
        ],
        customInstruction: "",
      }),
    })
  );
  assert.equal(missingCustomResp.status, 400);
  assert.equal(
    ((await missingCustomResp.json()) as { code: string }).code,
    "instructionRequired"
  );
});

test("handleAIAssistantRequest returns validated suggestions and strips hallucinated targetIds", async () => {
  let capturedPrompt = "";
  const mockFetcher: typeof fetch = async (_url, init) => {
    capturedPrompt = String(init?.body ?? "");
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              summary: "已按 JD 要求强化 Go 分布式架构与关键词覆盖。",
              matchScore: 84,
              missingKeywords: ["Kubernetes", "Prometheus"],
              suggestions: [
                {
                  targetId: "experience:exp-1:details",
                  skillId: "resume-tailor",
                  category: "jd-match",
                  title: "突出分布式高并发成果",
                  reason: "原描述偏职责流水账，改写为成果导向并贴合 JD 核心技术栈。",
                  suggestedText:
                    "- 主导基于 Go 的高并发订单系统架构演进，支撑峰值 QPS 提升 [X%]",
                },
                {
                  targetId: "hallucinated:target",
                  skillId: "resume-tailor",
                  category: "jd-match",
                  title: "不存在的模块",
                  reason: "应被服务端过滤",
                  suggestedText: "- 应该被丢弃",
                },
                {
                  targetId: "basic:title",
                  skillId: "resume-ats-optimizer",
                  category: "ats",
                  title: "无变化测试",
                  reason: "文本未变化也应过滤",
                  suggestedText: "Golang后端开发",
                },
              ],
            }),
          },
        },
      ],
    });
  };

  const units = extractEditableResumeUnits(makeSampleResume());
  const resp = await handleAIAssistantRequest(
    new Request("http://localhost/api/ai-assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        connection: {
          provider: "openai",
          protocol: "chat-completions",
          apiKey: "sk-test-key",
          model: "gpt-4o-mini",
          baseUrl: "https://api.openai.com/v1",
        },
        mode: "jd-tailor",
        locale: "zh",
        jobDescription: "招聘高级 Go 后端工程师，熟悉高并发、gRPC、Kubernetes、Prometheus。",
        units,
      }),
    }),
    mockFetcher
  );

  assert.equal(resp.status, 200);
  const data = (await resp.json()) as {
    mode: string;
    activeSkills: string[];
    matchScore: number;
    missingKeywords: string[];
    suggestions: Array<{
      targetId: string;
      sectionId: string;
      status: string;
      originalText: string;
      suggestedText: string;
    }>;
  };

  assert.ok(capturedPrompt.includes("resume-tailor"));
  assert.equal(data.mode, "jd-tailor");
  assert.deepEqual(data.activeSkills, ["resume-tailor", "resume-ats-optimizer"]);
  assert.equal(data.matchScore, 84);
  assert.deepEqual(data.missingKeywords, ["Kubernetes", "Prometheus"]);
  // Hallucinated target and no-op suggestion must be filtered out
  assert.equal(data.suggestions.length, 1);
  assert.equal(data.suggestions[0].targetId, "experience:exp-1:details");
  assert.equal(data.suggestions[0].sectionId, "experience");
  assert.equal(data.suggestions[0].status, "pending");
  assert.ok(data.suggestions[0].originalText.includes("负责订单系统开发和维护"));
});

test("sidebar onboarding guide shows once per resume and reappears only for new resumes", () => {
  const storage = makeMemoryStorage();

  assert.equal(shouldShowSidebarGuide(null, storage), false);
  assert.equal(shouldShowSidebarGuide("resume-A", storage), true);

  // Dismissing resume-A hides it permanently for resume-A
  dismissSidebarGuide("resume-A", storage);
  assert.equal(shouldShowSidebarGuide("resume-A", storage), false);

  // Creating & opening a brand new resume-B shows the guide once again
  assert.equal(shouldShowSidebarGuide("resume-B", storage), true);
  dismissSidebarGuide("resume-B", storage);
  assert.equal(shouldShowSidebarGuide("resume-B", storage), false);
  assert.equal(shouldShowSidebarGuide("resume-A", storage), false);
});

test("P2: entity decoding order, links/ordered lists preserved, disabled sections skipped", () => {
  assert.equal(htmlToPlainText("<p>&amp;lt;b&amp;gt;</p>"), "&lt;b&gt;");
  const plain = htmlToPlainText('<ol><li><p>one</p></li><li><p>two</p></li></ol>');
  assert.equal(plain, "1. one\n2. two");
  assert.equal(htmlToPlainText('<p><a href="https://a.com/x">site</a></p>'), "[site](https://a.com/x)");
  const html = normalizeAssistantValue("1. a\n2. b\n[x](https://a.com) [bad](javascript:alert(1))", "html");
  assert.ok(html.startsWith("<ol>"));
  assert.ok(html.includes('<a href="https://a.com/"'));
  assert.ok(!html.includes("<a href=\"javascript"));
  const r = makeSampleResume();
  r.menuSections = r.menuSections.map((s) => (s.id === "skills" ? { ...s, enabled: false } : s));
  assert.ok(!extractEditableResumeUnits(r).some((u) => u.sectionId === "skills"));

  // toAppliedPlainText matches applied HTML plain text even with **bold** and links
  const boldAndLinkSuggestion = "- **核心架构**：开源项目见 [GitHub](https://github.com/example/repo)";
  const appliedHtml = normalizeAssistantValue(boldAndLinkSuggestion, "html");
  assert.equal(
    htmlToPlainText(appliedHtml),
    toAppliedPlainText(boldAndLinkSuggestion, "html")
  );
});
