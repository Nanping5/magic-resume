import type { ResumeData } from "@/types/resume";

export type AssistantMode =
  | "quick-optimize"
  | "jd-tailor"
  | "quantify"
  | "ats-audit"
  | "custom";

export type ResumeSkillId =
  | "resume-bullet-writer"
  | "resume-tailor"
  | "resume-ats-optimizer"
  | "resume-quantifier"
  | "tech-resume-optimizer";

export type SuggestionCategory =
  | "impact"
  | "jd-match"
  | "quantify"
  | "ats"
  | "clarity"
  | "custom";

export type SuggestionStatus = "pending" | "accepted" | "rejected";

export interface EditableResumeUnit {
  targetId: string;
  sectionId: string;
  sectionLabel: string;
  itemLabel: string;
  fieldType: "text" | "html";
  plainText: string;
  rawValue: string;
}

export interface AssistantSuggestion {
  id: string;
  targetId: string;
  sectionId: string;
  sectionLabel: string;
  itemLabel: string;
  fieldType: "text" | "html";
  skillId: ResumeSkillId;
  category: SuggestionCategory;
  title: string;
  reason: string;
  originalText: string;
  suggestedText: string;
  status: SuggestionStatus;
}

export interface AssistantAnalysisResult {
  mode: AssistantMode;
  activeSkills: ResumeSkillId[];
  summary: string;
  matchScore?: number;
  missingKeywords: string[];
  suggestions: AssistantSuggestion[];
  analyzedAt: string;
}

export const ASSISTANT_MODES: readonly AssistantMode[] = [
  "quick-optimize",
  "jd-tailor",
  "quantify",
  "ats-audit",
  "custom",
] as const;

export const MODE_SKILLS_MAP: Record<AssistantMode, ResumeSkillId[]> = {
  "quick-optimize": ["resume-bullet-writer", "tech-resume-optimizer"],
  "jd-tailor": ["resume-tailor", "resume-ats-optimizer"],
  quantify: ["resume-quantifier", "resume-bullet-writer"],
  "ats-audit": ["resume-ats-optimizer", "tech-resume-optimizer"],
  custom: ["resume-bullet-writer", "resume-tailor"],
};

export const RESUME_SKILL_IDS: readonly ResumeSkillId[] = [
  "resume-bullet-writer",
  "resume-tailor",
  "resume-ats-optimizer",
  "resume-quantifier",
  "tech-resume-optimizer",
] as const;

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&amp;/gi, "&");
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeLinkUrl(raw: string): string | null {
  const trimmed = decodeHtmlEntities(raw).trim();
  if (!trimmed || /[\s<>"']/.test(trimmed)) return null;
  if (/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Convert Tiptap/rich-text HTML into clean, readable plain text preserving
 * ordered/unordered bullets, links, and paragraph breaks for LLM analysis.
 */
export function htmlToPlainText(html: string | undefined | null): string {
  if (!html) return "";
  const withLinks = html.replace(
    /<a\b[^>]*\bhref=(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi,
    (_full, dq: string | undefined, sq: string | undefined, inner: string) => {
      const safeHref = sanitizeLinkUrl(dq ?? sq ?? "");
      // Keep HTML entities encoded until the single decodeHtmlEntities pass after tag stripping,
      // so entity-encoded angle brackets like `vector&lt;int&gt;` are never stripped as tags
      // or double-decoded.
      const strippedInner = inner.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      const decodedInner = decodeHtmlEntities(strippedInner).replace(/\s+/g, " ").trim();
      if (!safeHref) return strippedInner;
      const escapedHref = escapeHtml(safeHref);
      if (!decodedInner || decodedInner === safeHref) return escapedHref;
      return `[${strippedInner}](${escapedHref})`;
    }
  );

  const withOrderedLists = withLinks.replace(
    /<ol\b[^>]*>([\s\S]*?)<\/ol>/gi,
    (_full, inner: string) => {
      let index = 1;
      return inner.replace(
        /<li\b[^>]*>([\s\S]*?)<\/li>/gi,
        (_liFull, liBody: string) => `\n${index++}. ${liBody}\n`
      );
    }
  );

  const normalized = withOrderedLists
    .replace(/\r\n/g, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/li>\s*<li[^>]*>/gi, "\n- ")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<\/li>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|ul|ol)>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  return decodeHtmlEntities(normalized)
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0 && line !== "-")
    .join("\n")
    .trim();
}

function formatBoldText(text: string): string {
  return escapeHtml(text).replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
}

function formatInlineText(text: string): string {
  const linkPattern = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
  let result = "";
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = linkPattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      result += formatBoldText(text.slice(lastIndex, match.index));
    }
    const label = match[1];
    const safeUrl = sanitizeLinkUrl(match[2]);
    if (safeUrl) {
      result += `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${formatBoldText(label)}</a>`;
    } else {
      result += formatBoldText(match[0]);
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    result += formatBoldText(text.slice(lastIndex));
  }
  return result;
}

/**
 * Normalize assistant-proposed plain text into safe HTML suitable for Tiptap
 * rich-text fields, or clean plain text for single-line text fields.
 */
export function normalizeAssistantValue(
  suggestedText: string,
  fieldType: "text" | "html"
): string {
  const trimmed = suggestedText.replace(/\r\n/g, "\n").trim();
  if (fieldType === "text") {
    return trimmed
      .replace(/^[-*•]\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, "$1")
      .replace(/\*\*([^*]+?)\*\*/g, "$1")
      .replace(/\s*\n+\s*/g, " ")
      .trim();
  }

  const lines = trimmed
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return "";
  }

  const unorderedPattern = /^[-*•▪●]\s+/;
  const orderedPattern = /^\d+[.)]\s+/;
  const blocks: string[] = [];
  let currentListType: "ul" | "ol" | null = null;
  let currentListItems: string[] = [];

  const flushList = () => {
    if (currentListItems.length > 0 && currentListType) {
      const tag = currentListType;
      blocks.push(
        `<${tag}>${currentListItems.map((item) => `<li><p>${formatInlineText(item)}</p></li>`).join("")}</${tag}>`
      );
      currentListItems = [];
      currentListType = null;
    }
  };

  for (const line of lines) {
    if (unorderedPattern.test(line)) {
      if (currentListType && currentListType !== "ul") {
        flushList();
      }
      currentListType = "ul";
      const cleaned = line.replace(unorderedPattern, "").trim();
      if (cleaned) {
        currentListItems.push(cleaned);
      }
    } else if (orderedPattern.test(line)) {
      if (currentListType && currentListType !== "ol") {
        flushList();
      }
      currentListType = "ol";
      const cleaned = line.replace(orderedPattern, "").trim();
      if (cleaned) {
        currentListItems.push(cleaned);
      }
    } else {
      flushList();
      blocks.push(`<p>${formatInlineText(line)}</p>`);
    }
  }
  flushList();

  return blocks.join("");
}

/**
 * Returns the plain-text representation that will live in the resume after
 * `suggestedText` is normalized and applied, allowing accurate undo/drift
 * comparison even when the suggestion contains bold markers, links, or lists.
 */
export function toAppliedPlainText(
  suggestedText: string,
  fieldType: "text" | "html"
): string {
  const normalized = normalizeAssistantValue(suggestedText, fieldType);
  return fieldType === "html" ? htmlToPlainText(normalized) : normalized;
}

function getSectionTitleMap(resume: ResumeData): Record<string, string> {
  const map: Record<string, string> = {};
  for (const section of resume.menuSections || []) {
    map[section.id] = section.title;
  }
  return map;
}

/**
 * Extract all non-empty editable content units from a ResumeData snapshot
 * with stable deterministic targetIds so suggestions can be safely mapped back.
 */
export function extractEditableResumeUnits(
  resume: ResumeData | null | undefined
): EditableResumeUnit[] {
  if (!resume) return [];

  const sectionTitles = getSectionTitleMap(resume);
  const disabledSections = new Set(
    (resume.menuSections || [])
      .filter((section) => section.enabled === false)
      .map((section) => section.id)
  );
  const isSectionEnabled = (sectionId: string) =>
    !disabledSections.has(sectionId);
  const units: EditableResumeUnit[] = [];

  const pushUnit = (
    targetId: string,
    sectionId: string,
    defaultSectionLabel: string,
    itemLabel: string,
    fieldType: "text" | "html",
    rawValue: string | undefined | null
  ) => {
    if (!isSectionEnabled(sectionId)) return;
    const raw = typeof rawValue === "string" ? rawValue : "";
    const plain =
      fieldType === "html" ? htmlToPlainText(raw) : raw.trim();
    if (!plain) return;
    units.push({
      targetId,
      sectionId,
      sectionLabel: sectionTitles[sectionId] || defaultSectionLabel,
      itemLabel,
      fieldType,
      plainText: plain,
      rawValue: raw,
    });
  };

  pushUnit(
    "basic:title",
    "basic",
    "基本信息",
    "目标职位",
    "text",
    resume.basic?.title
  );

  pushUnit(
    "skillContent",
    "skills",
    "专业技能",
    "专业技能",
    "html",
    resume.skillContent
  );

  pushUnit(
    "selfEvaluationContent",
    "selfEvaluation",
    "自我评价",
    "自我评价",
    "html",
    resume.selfEvaluationContent
  );

  for (const exp of resume.experience || []) {
    if (exp.visible === false) continue;
    const label = [exp.company, exp.position].filter(Boolean).join(" · ") || "工作经历";
    pushUnit(
      `experience:${exp.id}:position`,
      "experience",
      "工作经验",
      `${label}（职位）`,
      "text",
      exp.position
    );
    pushUnit(
      `experience:${exp.id}:details`,
      "experience",
      "工作经验",
      label,
      "html",
      exp.details
    );
  }

  for (const project of resume.projects || []) {
    if (project.visible === false) continue;
    const label = [project.name, project.role].filter(Boolean).join(" · ") || "项目经历";
    pushUnit(
      `projects:${project.id}:role`,
      "projects",
      "项目经历",
      `${label}（角色）`,
      "text",
      project.role
    );
    pushUnit(
      `projects:${project.id}:description`,
      "projects",
      "项目经历",
      label,
      "html",
      project.description
    );
  }

  for (const edu of resume.education || []) {
    if (edu.visible === false) continue;
    const label = [edu.school, edu.major].filter(Boolean).join(" · ") || "教育经历";
    pushUnit(
      `education:${edu.id}:description`,
      "education",
      "教育经历",
      label,
      "html",
      edu.description
    );
  }

  for (const pub of resume.publications || []) {
    if (pub.visible === false) continue;
    const label = pub.title || "论文发表";
    pushUnit(
      `publications:${pub.id}:description`,
      "publications",
      "论文发表",
      label,
      "html",
      pub.description
    );
  }

  for (const [sectionId, items] of Object.entries(resume.customData || {})) {
    const defaultLabel = sectionTitles[sectionId] || "自定义模块";
    for (const item of items || []) {
      if (item.visible === false) continue;
      const label = [item.title, item.subtitle].filter(Boolean).join(" · ") || defaultLabel;
      pushUnit(
        `customData:${sectionId}:${item.id}:description`,
        sectionId,
        defaultLabel,
        label,
        "html",
        item.description
      );
    }
  }

  return units;
}

export function hasAnalyzableResumeContent(
  resume: ResumeData | null | undefined
): boolean {
  return extractEditableResumeUnits(resume).length > 0;
}

/**
 * Pure, lossless patch application for a single suggestion (with optional user
 * manual override text). Returns null if the target no longer exists.
 */
export function buildResumePatchForSuggestion(
  resume: ResumeData,
  suggestion: Pick<AssistantSuggestion, "targetId" | "fieldType" | "suggestedText">,
  overrideText?: string
): Partial<ResumeData> | null {
  const nextText = (overrideText ?? suggestion.suggestedText).trim();
  if (!nextText) return null;

  const formatted = normalizeAssistantValue(nextText, suggestion.fieldType);
  if (!formatted) return null;

  const target = suggestion.targetId;

  if (target === "basic:title") {
    return {
      basic: {
        ...resume.basic,
        title: formatted,
      },
    };
  }

  if (target === "skillContent") {
    return { skillContent: formatted };
  }

  if (target === "selfEvaluationContent") {
    return { selfEvaluationContent: formatted };
  }

  const parts = target.split(":");
  if (parts[0] === "experience" && parts.length === 3) {
    const [, itemId, field] = parts;
    if (field !== "position" && field !== "details") return null;
    const index = (resume.experience || []).findIndex((e) => e.id === itemId);
    if (index === -1) return null;
    const updated = resume.experience.map((item) =>
      item.id === itemId ? { ...item, [field]: formatted } : item
    );
    return { experience: updated };
  }

  if (parts[0] === "projects" && parts.length === 3) {
    const [, itemId, field] = parts;
    if (field !== "role" && field !== "description") return null;
    const index = (resume.projects || []).findIndex((p) => p.id === itemId);
    if (index === -1) return null;
    const updated = resume.projects.map((item) =>
      item.id === itemId ? { ...item, [field]: formatted } : item
    );
    return { projects: updated };
  }

  if (parts[0] === "education" && parts.length === 3 && parts[2] === "description") {
    const [, itemId] = parts;
    const index = (resume.education || []).findIndex((e) => e.id === itemId);
    if (index === -1) return null;
    const updated = resume.education.map((item) =>
      item.id === itemId ? { ...item, description: formatted } : item
    );
    return { education: updated };
  }

  if (parts[0] === "publications" && parts.length === 3 && parts[2] === "description") {
    const [, itemId] = parts;
    const publications = resume.publications || [];
    const index = publications.findIndex((p) => p.id === itemId);
    if (index === -1) return null;
    const updated = publications.map((item) =>
      item.id === itemId ? { ...item, description: formatted } : item
    );
    return { publications: updated };
  }

  if (parts[0] === "customData" && parts.length === 4 && parts[3] === "description") {
    const [, sectionId, itemId] = parts;
    const items = resume.customData?.[sectionId];
    if (!Array.isArray(items)) return null;
    const index = items.findIndex((i) => i.id === itemId);
    if (index === -1) return null;
    return {
      customData: {
        ...resume.customData,
        [sectionId]: items.map((item) =>
          item.id === itemId ? { ...item, description: formatted } : item
        ),
      },
    };
  }

  return null;
}

/**
 * Apply multiple suggestions atomically onto a working copy of ResumeData so
 * the caller can commit a single `updateResume(id, patch)` (one undo step)
 * without losing earlier updates to the same section array.
 */
export function buildBatchResumePatch(
  resume: ResumeData,
  suggestions: Array<
    Pick<AssistantSuggestion, "id" | "targetId" | "fieldType" | "suggestedText">
  >
): { patch: Partial<ResumeData>; appliedIds: string[] } {
  let working: ResumeData = {
    ...resume,
    basic: { ...resume.basic },
    experience: [...(resume.experience || [])],
    projects: [...(resume.projects || [])],
    education: [...(resume.education || [])],
    publications: resume.publications ? [...resume.publications] : undefined,
    customData: { ...(resume.customData || {}) },
  };

  const patch: Partial<ResumeData> = {};
  const appliedIds: string[] = [];

  for (const suggestion of suggestions) {
    const singlePatch = buildResumePatchForSuggestion(working, suggestion);
    if (!singlePatch) continue;

    working = {
      ...working,
      ...singlePatch,
    };

    if (singlePatch.basic) patch.basic = working.basic;
    if (singlePatch.skillContent !== undefined) patch.skillContent = working.skillContent;
    if (singlePatch.selfEvaluationContent !== undefined) {
      patch.selfEvaluationContent = working.selfEvaluationContent;
    }
    if (singlePatch.experience) patch.experience = working.experience;
    if (singlePatch.projects) patch.projects = working.projects;
    if (singlePatch.education) patch.education = working.education;
    if (singlePatch.publications) patch.publications = working.publications;
    if (singlePatch.customData) patch.customData = working.customData;

    appliedIds.push(suggestion.id);
  }

  return { patch, appliedIds };
}

/**
 * Look up the current plain text of a unit in the live resume so the UI can
 * display up-to-date before/after comparison even after earlier edits.
 */
export function getLiveUnitPlainText(
  resume: ResumeData | null | undefined,
  targetId: string
): string | null {
  if (!resume) return null;
  const unit = extractEditableResumeUnits(resume).find(
    (item) => item.targetId === targetId
  );
  return unit ? unit.plainText : null;
}
