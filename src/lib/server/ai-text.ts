import { AI_MODEL_CONFIGS, type AIModelType } from "../../config/ai";
import { AI_PROVIDER_DEFINITIONS, OFFICIAL_AI_PROVIDER } from "../../config/ai-models";
import { combineAbortSignals } from "../abort-signal";
import { ResumeImportError, parseJsonPayload } from "../resume-import-schema";
import {
  assertOfficialAIQuota,
  estimateInputTokens,
  extractInputTokenUsage,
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

function maybeExtractStreamUsage(
  protocol: ReturnType<typeof validateAIConnection>["protocol"],
  eventPayload: unknown,
  fallbackEstimate: number
): InputTokenUsage | null {
  const data = asRecord(eventPayload);
  const candidate =
    protocol === "responses"
      ? asRecord(data.response ?? data)
      : data;
  if (
    candidate.usage ||
    candidate.usageMetadata
  ) {
    return extractInputTokenUsage(protocol, candidate, fallbackEstimate);
  }
  return null;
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
    const requestedProvider =
      typeof asRecord(body.connection).provider === "string"
        ? asRecord(body.connection).provider
        : typeof body.modelType === "string"
          ? body.modelType
          : "";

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
      disableThinking: task === "grammar",
      maxTokens: task === "test" ? 64 : 4096,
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

    // Never expose internal upstream error details when using the Official Free AI slot,
    // even if its upstream happens to be OrcaRouter.
    const includeUpstreamError =
      task === "test" &&
      connection.provider === "orcarouter" &&
      requestedProvider !== OFFICIAL_AI_PROVIDER;

    const response = await fetchAI(
      connection,
      generationInput,
      signal,
      fetcher,
      includeUpstreamError,
      isOfficial ? { allowPrivate: true } : undefined
    );

    if (task === "polish") {
      if (!response.body) throw new ResumeImportError("emptyOutput", 502);
      usageSettled = true;
      let observedUsage: InputTokenUsage | null = null;
      return new Response(
        createTextStream(response.body, connection.protocol, abort, {
          onRawEvent: (eventPayload) => {
            if (!isOfficial) return;
            const extracted = maybeExtractStreamUsage(
              connection.protocol,
              eventPayload,
              estimatedTokens
            );
            if (extracted) {
              observedUsage = extracted;
            }
          },
          onComplete: () => {
            if (isOfficial && authUserId) {
              recordOfficialAIUsage(
                authUserId,
                observedUsage ?? {
                  inputTokens: estimatedTokens,
                  cachedInputTokens: 0,
                  totalInputTokens: estimatedTokens,
                },
                {
                  dateUtc: quotaStatus?.dateUtc,
                  reservedInputTokens: estimatedTokens,
                }
              );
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
    let output: string;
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
        recordOfficialAIUsage(
          authUserId,
          extractInputTokenUsage(connection.protocol, payloadJson, estimatedTokens),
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
