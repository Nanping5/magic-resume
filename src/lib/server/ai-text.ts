import { AI_MODEL_CONFIGS, type AIModelType } from "../../config/ai";
import { AI_PROVIDER_DEFINITIONS } from "../../config/ai-models";
import { combineAbortSignals } from "../abort-signal";
import { ResumeImportError, parseJsonPayload } from "../resume-import-schema";
import {
  assertOfficialAIQuota,
  estimateInputTokens,
  extractInputTokenUsage,
  extractRawTokenUsage,
  recordOfficialAIUsage,
  releaseOfficialAIQuotaReservation,
  type InputTokenUsage,
} from "./ai-quota";
import {
  asRecord,
  createTextStream,
  fetchAI,
  isOfficialAIRequest,
  readAIOutput,
  validateAIConnection,
} from "./ai-provider";
import { GRAMMAR_PROMPT, POLISH_PROMPT } from "./ai-prompts";
import { readBoundedResponseJson, readLimitedJson } from "./ai-request";
import { authenticateRequest } from "./auth";
import { upstreamErrorResponse } from "./upstream-error";

const MAX_TEXT_REQUEST_BYTES = 256 * 1024; // 256 KB
const MAX_CONTENT_CHARS = 60_000;
const MAX_CUSTOM_INSTRUCTIONS_CHARS = 2_000;

function connectionFromRequest(body: Record<string, unknown>) {
  if (body.connection) return validateAIConnection(body.connection);
  // Keep already-open clients working while the saved configuration migrates.
  const provider = body.modelType;
  if (typeof provider !== "string" || !Object.hasOwn(AI_MODEL_CONFIGS, provider)) {
    throw new ResumeImportError("invalidProvider");
  }
  const legacy = AI_MODEL_CONFIGS[provider as AIModelType];
  const preset = AI_PROVIDER_DEFINITIONS[provider as AIModelType];
  return validateAIConnection({
    provider,
    protocol: preset.protocol,
    apiKey: body.apiKey,
    model: legacy.requiresModelId ? body.model || preset.defaultModel : legacy.defaultModel,
    baseUrl: provider === "openai" ? body.apiEndpoint : preset.baseUrl,
  });
}

function mergeStreamUsage(
  protocol: ReturnType<typeof validateAIConnection>["protocol"],
  eventPayload: unknown,
  current: {
    inputTokens?: number;
    cachedInputTokens?: number;
    totalInputTokens?: number;
    outputTokens?: number;
  }
) {
  const raw = extractRawTokenUsage(protocol, eventPayload);
  if (raw.totalInputTokens && raw.totalInputTokens > 0) {
    current.inputTokens = raw.inputTokens ?? 0;
    current.cachedInputTokens = raw.cachedInputTokens ?? 0;
    current.totalInputTokens = raw.totalInputTokens;
  }
  if (raw.outputTokens && raw.outputTokens > 0) {
    current.outputTokens = Math.max(current.outputTokens ?? 0, raw.outputTokens);
  }
}

export async function handleTextRequest(
  request: Request,
  task: "polish" | "grammar" | "test",
  fetcher: typeof fetch = fetch,
  options?: { userId?: string }
) {
  let reservedQuota:
    | { userId: string; tokens: number; dateUtc: string }
    | null = null;
  let usageSettled = false;

  try {
    const body = asRecord(await readLimitedJson(request, MAX_TEXT_REQUEST_BYTES));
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

    const connection = connectionFromRequest(body);
    if (task !== "test") {
      if (typeof body.content !== "string" || !body.content.trim()) {
        throw new ResumeImportError("invalidRequest");
      }
      if (body.content.length > MAX_CONTENT_CHARS) {
        throw new ResumeImportError("requestTooLarge", 413);
      }
    }

    const custom =
      typeof body.customInstructions === "string"
        ? body.customInstructions.trim().slice(0, MAX_CUSTOM_INSTRUCTIONS_CHARS)
        : "";
    const system =
      task === "grammar"
        ? GRAMMAR_PROMPT
        : task === "test"
          ? "Reply with exactly OK."
          : POLISH_PROMPT;
    const text =
      task === "test"
        ? "Test this connection."
        : task === "polish" && custom
          ? `<user_preference>\n${custom}\n</user_preference>\n\n<resume_content>\n${String(body.content)}\n</resume_content>`
          : String(body.content);

    const generationInput = {
      system,
      text,
      json: task === "grammar",
      stream: task === "polish",
      includeUsage: isOfficial,
      disableThinking: task === "grammar" || task === "test",
      maxTokens: task === "test" ? 1024 : 4096,
    };

    const estimatedTokens = estimateInputTokens(generationInput);
    const quotaStatus =
      isOfficial && authUserId
        ? assertOfficialAIQuota(authUserId, estimatedTokens)
        : null;
    if (quotaStatus && authUserId) {
      reservedQuota = {
        userId: authUserId,
        tokens: estimatedTokens,
        dateUtc: quotaStatus.dateUtc,
      };
    }

    const abort = new AbortController();
    const signal = combineAbortSignals([
      request.signal,
      abort.signal,
      AbortSignal.timeout(120_000),
    ]);

    const response = await fetchAI(
      connection,
      generationInput,
      signal,
      fetcher,
      false,
      isOfficial ? { allowPrivate: true } : undefined
    );

    if (task === "polish") {
      if (!response.body) throw new ResumeImportError("emptyOutput", 502);
      usageSettled = true;
      const observedUsage: {
        inputTokens?: number;
        cachedInputTokens?: number;
        totalInputTokens?: number;
        outputTokens?: number;
      } = {};
      return new Response(
        createTextStream(response.body, connection.protocol, abort, {
          onRawEvent: (eventPayload) => {
            if (!isOfficial) return;
            mergeStreamUsage(connection.protocol, eventPayload, observedUsage);
          },
          onComplete: ({ emittedChars }) => {
            if (isOfficial && authUserId) {
              const fallbackOutputEstimate =
                emittedChars > 0 ? Math.ceil(emittedChars / 2) : 0;
              const settledUsage: InputTokenUsage = {
                inputTokens:
                  observedUsage.totalInputTokens && observedUsage.totalInputTokens > 0
                    ? (observedUsage.inputTokens ?? 0)
                    : estimatedTokens,
                cachedInputTokens:
                  observedUsage.totalInputTokens && observedUsage.totalInputTokens > 0
                    ? (observedUsage.cachedInputTokens ?? 0)
                    : 0,
                totalInputTokens:
                  observedUsage.totalInputTokens && observedUsage.totalInputTokens > 0
                    ? observedUsage.totalInputTokens
                    : estimatedTokens,
                outputTokens:
                  observedUsage.outputTokens && observedUsage.outputTokens > 0
                    ? observedUsage.outputTokens
                    : fallbackOutputEstimate,
              };
              recordOfficialAIUsage(authUserId, settledUsage, {
                dateUtc: quotaStatus?.dateUtc,
                reservedInputTokens: estimatedTokens,
              });
            }
          },
        }),
        {
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
          },
        }
      );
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

    if (task === "test") {
      if (!/^OK[.!]?$/i.test(output.trim())) {
        throw new ResumeImportError("invalidOutput", 502);
      }
      return Response.json({ ok: true });
    }
    const parsed = asRecord(parseJsonPayload(output));
    if (!Array.isArray(parsed.errors)) throw new ResumeImportError("invalidOutput", 502);
    return Response.json({
      choices: [{ message: { content: JSON.stringify(parsed) } }],
    });
  } catch (error) {
    if (reservedQuota && !usageSettled) {
      releaseOfficialAIQuotaReservation(
        reservedQuota.userId,
        reservedQuota.tokens,
        reservedQuota.dateUtc
      );
    }
    if (error instanceof ResumeImportError && error.upstream) {
      return upstreamErrorResponse(error);
    }
    const known = error instanceof ResumeImportError;
    const timeout =
      error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
    const code = known ? error.code : timeout ? "timeout" : "networkError";
    return Response.json(
      { code, error: { code, message: `AI request failed (${code})` } },
      { status: known ? error.status : timeout ? 504 : 502 }
    );
  }
}
