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
  assertOfficialAIQuota,
  estimateInputTokens,
  extractInputTokenUsage,
  recordOfficialAIUsage,
  releaseOfficialAIQuotaReservation,
} from "./ai-quota";
import {
  asRecord,
  fetchAI,
  isOfficialAIRequest,
  readAIOutput,
  validateAIConnection,
} from "./ai-provider";
import { readBoundedResponseJson, readLimitedJson } from "./ai-request";
import { authenticateRequest } from "./auth";
import {
  buildAssistantSystemPrompt,
  buildAssistantUserPrompt,
} from "./resume-skills";
import { upstreamErrorResponse } from "./upstream-error";

const MAX_ASSISTANT_BODY_BYTES = 256 * 1024; // 256 KB
const MAX_UNITS = 40;
const MAX_UNIT_TEXT_LENGTH = 6000;
const MAX_TOTAL_UNITS_CHARS = 60_000;
const MAX_LABEL_LENGTH = 80;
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

function sanitizeLabel(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const cleaned = value.replace(/[\r\n\t]+/g, " ").trim().slice(0, MAX_LABEL_LENGTH);
  return cleaned || fallback;
}

function normalizeUnits(rawUnits: unknown): EditableResumeUnit[] {
  if (!Array.isArray(rawUnits)) return [];
  const seen = new Set<string>();
  const units: EditableResumeUnit[] = [];
  let totalChars = 0;

  for (const item of rawUnits) {
    if (units.length >= MAX_UNITS) break;
    const rec = asRecord(item);
    const targetId =
      typeof rec.targetId === "string"
        ? rec.targetId.trim().slice(0, 128)
        : "";
    const plainText =
      typeof rec.plainText === "string"
        ? rec.plainText.trim().slice(0, MAX_UNIT_TEXT_LENGTH)
        : "";
    if (!targetId || !plainText || seen.has(targetId)) continue;
    if (totalChars + plainText.length > MAX_TOTAL_UNITS_CHARS) break;

    seen.add(targetId);
    totalChars += plainText.length;
    units.push({
      targetId,
      sectionId: sanitizeLabel(rec.sectionId, "basic"),
      sectionLabel: sanitizeLabel(rec.sectionLabel, targetId),
      itemLabel: sanitizeLabel(rec.itemLabel, targetId),
      fieldType: rec.fieldType === "text" ? "text" : "html",
      plainText,
      rawValue: plainText,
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
  fetcher: typeof fetch = fetch,
  options?: { userId?: string }
): Promise<Response> {
  try {
    const body = asRecord(await readLimitedJson(request, MAX_ASSISTANT_BODY_BYTES));
    const isOfficial = isOfficialAIRequest(body.connection) || isOfficialAIRequest(body);

    let authUserId = options?.userId;
    if (isOfficial && !authUserId) {
      authUserId = authenticateRequest(request)?.user.id;
      if (!authUserId) {
        return Response.json(
          {
            code: "unauthorized",
            error: { code: "unauthorized", message: "Authentication required" },
          },
          { status: 401 }
        );
      }
    }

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

    const generationInput = {
      system,
      text,
      json: true,
      stream: false,
      disableThinking: true,
      maxTokens: 4096,
    };

    const estimatedTokens = estimateInputTokens(generationInput);
    const quotaStatus =
      isOfficial && authUserId
        ? assertOfficialAIQuota(authUserId, estimatedTokens)
        : null;
    let usageSettled = false;

    const signal = combineAbortSignals([
      request.signal,
      AbortSignal.timeout(120_000),
    ]);

    let response: Response;
    try {
      response = await fetchAI(
        connection,
        generationInput,
        signal,
        fetcher,
        false,
        isOfficial ? { allowPrivate: true } : undefined
      );
    } catch (error) {
      if (quotaStatus && authUserId && !usageSettled) {
        releaseOfficialAIQuotaReservation(
          authUserId,
          estimatedTokens,
          quotaStatus.dateUtc
        );
      }
      throw error;
    }

    let payloadJson: unknown = undefined;
    let output = "";
    try {
      payloadJson = await readBoundedResponseJson(response);
      output = readAIOutput(connection.protocol, payloadJson);
    } catch (error) {
      if (error instanceof ResumeImportError) throw error;
      if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) throw error;
      throw new ResumeImportError("invalidOutput", 502);
    } finally {
      if (isOfficial && authUserId) {
        usageSettled = true;
        const fallbackOutputEstimate = output ? Math.ceil(output.length / 2) : 0;
        recordOfficialAIUsage(
          authUserId,
          extractInputTokenUsage(
            connection.protocol,
            payloadJson,
            estimatedTokens,
            fallbackOutputEstimate
          ),
          {
            dateUtc: quotaStatus?.dateUtc,
            reservedInputTokens: estimatedTokens,
          }
        );
      }
    }

    const parsed = asRecord(parseJsonPayload(output));
    if (!Array.isArray(parsed.suggestions)) {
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
