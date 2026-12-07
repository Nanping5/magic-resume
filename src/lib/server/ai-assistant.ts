import { combineAbortSignals } from "../abort-signal";
import {
  ASSISTANT_MODES,
  MODE_SKILLS_MAP,
  RESUME_SKILL_IDS,
  type AssistantAnalysisResult,
  type AssistantMode,
  type AssistantSuggestion,
  type EditableResumeUnit,
  type ResumeSkillId,
  type SuggestionCategory,
} from "../ai-assistant";
import { ResumeImportError, parseJsonPayload } from "../resume-import-schema";
import {
  asRecord,
  fetchAI,
  readAIOutput,
  validateAIConnection,
} from "./ai-provider";
import { readLimitedJson } from "./ai-request";
import {
  buildAssistantSystemPrompt,
  buildAssistantUserPrompt,
} from "./resume-skills";
import { upstreamErrorResponse } from "./upstream-error";

const MAX_UNITS = 40;
const MAX_UNIT_TEXT_LENGTH = 6000;
const MAX_JD_LENGTH = 12000;
const MAX_INSTRUCTION_LENGTH = 4000;

const VALID_CATEGORIES = new Set<SuggestionCategory>([
  "impact",
  "jd-match",
  "quantify",
  "ats",
  "clarity",
  "custom",
]);

function defaultCategoryForMode(mode: AssistantMode): SuggestionCategory {
  switch (mode) {
    case "jd-tailor":
      return "jd-match";
    case "quantify":
      return "quantify";
    case "ats-audit":
      return "ats";
    case "custom":
      return "custom";
    default:
      return "impact";
  }
}

function normalizeUnits(rawUnits: unknown): EditableResumeUnit[] {
  if (!Array.isArray(rawUnits)) return [];
  const seen = new Set<string>();
  const units: EditableResumeUnit[] = [];

  for (const item of rawUnits) {
    if (units.length >= MAX_UNITS) break;
    const rec = asRecord(item);
    const targetId = typeof rec.targetId === "string" ? rec.targetId.trim() : "";
    const plainText =
      typeof rec.plainText === "string"
        ? rec.plainText.trim().slice(0, MAX_UNIT_TEXT_LENGTH)
        : "";
    if (!targetId || !plainText || seen.has(targetId)) continue;

    seen.add(targetId);
    units.push({
      targetId,
      sectionId:
        typeof rec.sectionId === "string" && rec.sectionId.trim()
          ? rec.sectionId.trim()
          : "basic",
      sectionLabel:
        typeof rec.sectionLabel === "string" && rec.sectionLabel.trim()
          ? rec.sectionLabel.trim()
          : targetId,
      itemLabel:
        typeof rec.itemLabel === "string" && rec.itemLabel.trim()
          ? rec.itemLabel.trim()
          : targetId,
      fieldType: rec.fieldType === "text" ? "text" : "html",
      plainText,
      rawValue: typeof rec.rawValue === "string" ? rec.rawValue : plainText,
    });
  }

  return units;
}

function parseMode(value: unknown): AssistantMode | null {
  if (typeof value !== "string") return null;
  return ASSISTANT_MODES.includes(value as AssistantMode)
    ? (value as AssistantMode)
    : null;
}

function normalizeSuggestions(
  rawSuggestions: unknown,
  units: EditableResumeUnit[],
  mode: AssistantMode
): AssistantSuggestion[] {
  if (!Array.isArray(rawSuggestions)) return [];

  const unitByTarget = new Map<string, EditableResumeUnit>(
    units.map((unit) => [unit.targetId, unit])
  );
  const activeSkills = MODE_SKILLS_MAP[mode];
  const usedTargets = new Set<string>();
  const results: AssistantSuggestion[] = [];

  for (const item of rawSuggestions) {
    const rec = asRecord(item);
    const targetId = typeof rec.targetId === "string" ? rec.targetId.trim() : "";
    const unit = unitByTarget.get(targetId);
    if (!unit || usedTargets.has(targetId)) continue;

    const suggestedText =
      typeof rec.suggestedText === "string" ? rec.suggestedText.trim() : "";
    if (!suggestedText) continue;

    // Skip no-op suggestions where text is identical to original
    const normalizedOrig = unit.plainText.replace(/\s+/g, " ").trim();
    const normalizedNext = suggestedText.replace(/\s+/g, " ").trim();
    if (normalizedOrig === normalizedNext) continue;

    const rawSkill = typeof rec.skillId === "string" ? rec.skillId.trim() : "";
    const skillId: ResumeSkillId = RESUME_SKILL_IDS.includes(
      rawSkill as ResumeSkillId
    )
      ? (rawSkill as ResumeSkillId)
      : activeSkills[0];

    const rawCategory =
      typeof rec.category === "string" ? rec.category.trim() : "";
    const category: SuggestionCategory = VALID_CATEGORIES.has(
      rawCategory as SuggestionCategory
    )
      ? (rawCategory as SuggestionCategory)
      : defaultCategoryForMode(mode);

    const title =
      typeof rec.title === "string" && rec.title.trim()
        ? rec.title.trim().slice(0, 80)
        : unit.itemLabel;
    const reason =
      typeof rec.reason === "string" && rec.reason.trim()
        ? rec.reason.trim().slice(0, 500)
        : "";

    usedTargets.add(targetId);
    results.push({
      id: `sug-${results.length + 1}-${targetId}`,
      targetId: unit.targetId,
      sectionId: unit.sectionId,
      sectionLabel: unit.sectionLabel,
      itemLabel: unit.itemLabel,
      fieldType: unit.fieldType,
      skillId,
      category,
      title,
      reason,
      originalText: unit.plainText,
      suggestedText,
      status: "pending",
    });
  }

  return results;
}

export async function handleAIAssistantRequest(
  request: Request,
  fetcher: typeof fetch = fetch
): Promise<Response> {
  try {
    const body = asRecord(await readLimitedJson(request, 512 * 1024));
    const connection = validateAIConnection(body.connection);
    const mode = parseMode(body.mode);
    if (!mode) {
      return Response.json(
        {
          code: "invalidMode",
          error: { code: "invalidMode", message: "Unsupported AI assistant mode." },
        },
        { status: 400 }
      );
    }

    const units = normalizeUnits(body.units);
    if (units.length === 0) {
      return Response.json(
        {
          code: "emptyResume",
          error: {
            code: "emptyResume",
            message: "Resume has no analyzable content yet.",
          },
        },
        { status: 400 }
      );
    }

    const jobDescription =
      typeof body.jobDescription === "string"
        ? body.jobDescription.trim().slice(0, MAX_JD_LENGTH)
        : "";
    const customInstruction =
      typeof body.customInstruction === "string"
        ? body.customInstruction.trim().slice(0, MAX_INSTRUCTION_LENGTH)
        : "";

    if (mode === "jd-tailor" && !jobDescription) {
      return Response.json(
        {
          code: "jdRequired",
          error: {
            code: "jdRequired",
            message: "Job description is required for JD tailoring mode.",
          },
        },
        { status: 400 }
      );
    }

    if (mode === "custom" && !customInstruction) {
      return Response.json(
        {
          code: "instructionRequired",
          error: {
            code: "instructionRequired",
            message: "Custom instruction is required for custom modification mode.",
          },
        },
        { status: 400 }
      );
    }

    const locale = typeof body.locale === "string" ? body.locale : "zh";
    const system = buildAssistantSystemPrompt(mode, locale);
    const text = buildAssistantUserPrompt({
      mode,
      units,
      jobDescription: jobDescription || undefined,
      customInstruction: customInstruction || undefined,
    });

    const abort = new AbortController();
    const signal = combineAbortSignals([
      request.signal,
      abort.signal,
      AbortSignal.timeout(120_000),
    ]);

    const response = await fetchAI(
      connection,
      {
        system,
        text,
        json: true,
        stream: false,
        disableThinking: true,
      },
      signal,
      fetcher
    );

    let output: string;
    try {
      output = readAIOutput(connection.protocol, await response.json());
    } catch (error) {
      if (error instanceof ResumeImportError) throw error;
      throw new ResumeImportError("invalidOutput", 502);
    }

    const parsed = asRecord(parseJsonPayload(output));
    if (!Array.isArray(parsed.suggestions) && typeof parsed.summary !== "string") {
      throw new ResumeImportError("invalidOutput", 502);
    }

    const suggestions = normalizeSuggestions(parsed.suggestions, units, mode);
    const summary =
      typeof parsed.summary === "string" && parsed.summary.trim()
        ? parsed.summary.trim()
        : "";
    const missingKeywords = Array.isArray(parsed.missingKeywords)
      ? parsed.missingKeywords
          .filter((k): k is string => typeof k === "string" && k.trim().length > 0)
          .map((k) => k.trim())
          .slice(0, 20)
      : [];

    const rawScore = parsed.matchScore;
    const matchScore =
      typeof rawScore === "number" &&
      Number.isFinite(rawScore) &&
      rawScore >= 0 &&
      rawScore <= 100
        ? Math.round(rawScore)
        : undefined;

    const result: AssistantAnalysisResult = {
      mode,
      activeSkills: MODE_SKILLS_MAP[mode],
      summary,
      matchScore,
      missingKeywords,
      suggestions,
      analyzedAt: new Date().toISOString(),
    };

    return Response.json(result);
  } catch (error) {
    if (error instanceof ResumeImportError && error.upstream) {
      return upstreamErrorResponse(error);
    }
    const known = error instanceof ResumeImportError;
    const timeout =
      error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
    const code = known ? error.code : timeout ? "timeout" : "networkError";
    return Response.json(
      {
        code,
        error: { code, message: `AI assistant request failed (${code})` },
      },
      { status: known ? error.status : timeout ? 504 : 502 }
    );
  }
}
