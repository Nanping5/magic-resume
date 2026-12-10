import {
  AI_PROVIDERS,
  AI_PROVIDER_DEFINITIONS,
  OFFICIAL_AI_PROVIDER,
  isValidBaseUrl,
  type AIConnection,
  type AIProtocol,
} from "../../config/ai-models";
import { ResumeImportError } from "../resume-import-schema";
import { resolveOfficialAIConnection } from "./official-ai";
import {
  assertPublicEndpointUrl,
  fetchWithPinnedAddresses,
  isPrivateAiEndpointsAllowed,
  type VerifiedAddress,
} from "./ssrf";
import { readUpstreamError } from "./upstream-error";

export const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const textValue = (value: unknown) => (typeof value === "string" ? value : "");
const RETRYABLE_UPSTREAM_STATUSES = new Set([500, 502, 503, 504]);
const UPSTREAM_RETRY_DELAYS_MS = [250, 750] as const;
const PROXY_ELIGIBLE_PROVIDERS = new Set<AIConnection["provider"]>([
  "openai",
  "gemini",
  "anthropic",
]);

const BUILTIN_PROXY_HOSTS = new Set([
  "api.openai.com",
  "generativelanguage.googleapis.com",
  "api.anthropic.com",
]);
const MAX_SSE_LINE_CHARS = 512 * 1024;
const MAX_SSE_EVENT_CHARS = 512 * 1024;

type ProxyTransport = {
  dispatcher: unknown;
  fetcher: typeof fetch;
};

let proxyTransportCache: {
  proxyUrl: string;
  promise: Promise<ProxyTransport>;
} | null = null;

function isCloudflareWorker() {
  return "WebSocketPair" in globalThis;
}

function getProxyUrl() {
  return (
    process.env.AI_PROXY_URL ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy
  )?.trim();
}

function isBuiltInProxyHost(url: string): boolean {
  try {
    const hostname = new URL(url).hostname
      .trim()
      .replace(/^\[|\]$/g, "")
      .replace(/\.+$/, "")
      .toLowerCase();
    return BUILTIN_PROXY_HOSTS.has(hostname);
  } catch {
    return false;
  }
}

function isOfficialDeepSeekEndpoint(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname
      .trim()
      .replace(/\.+$/, "")
      .toLowerCase();
    return hostname === "api.deepseek.com";
  } catch {
    return false;
  }
}

function usesMaxCompletionTokens(provider: AIConnection["provider"], model: string): boolean {
  if (provider !== "openai") return false;
  const bare = model.trim().toLowerCase().split("/").pop() ?? "";
  return /^(?:o[134](?:-|$)|gpt-5(?:[-.]|$))/.test(bare);
}

async function getProxyTransport(
  provider: AIConnection["provider"],
  url: string,
  fetcher: typeof fetch,
  allowCustomProxy = false,
): Promise<ProxyTransport | undefined> {
  if (
    fetcher !== fetch ||
    !PROXY_ELIGIBLE_PROVIDERS.has(provider) ||
    isCloudflareWorker()
  )
    return undefined;
  const proxyUrl = getProxyUrl();
  if (!proxyUrl) return undefined;
  // Never route untrusted user custom endpoints through a local proxy unless
  // the host is an official built-in provider domain or private endpoints are explicitly allowed.
  if (!allowCustomProxy && !isBuiltInProxyHost(url)) {
    return undefined;
  }

  if (!proxyTransportCache || proxyTransportCache.proxyUrl !== proxyUrl) {
    const promise = (async () => {
      // Keep Node-only networking out of the Cloudflare Worker bundle. Vite
      // preserves this runtime import because the package name is not static.
      const packageName = "undici";
      const undici = await import(/* @vite-ignore */ packageName);
      return {
        dispatcher: new undici.ProxyAgent(proxyUrl),
        fetcher: undici.fetch as unknown as typeof fetch,
      };
    })();
    proxyTransportCache = { proxyUrl, promise };
    promise.catch(() => {
      if (proxyTransportCache?.promise === promise) {
        proxyTransportCache = null;
      }
    });
  }
  return proxyTransportCache.promise;
}

/** Share the runtime-safe, provider-scoped transport across all AI endpoints. */
export async function fetchAIProvider(
  provider: AIConnection["provider"],
  url: Parameters<typeof fetch>[0],
  options: RequestInit,
  fetcher: typeof fetch = fetch,
  extra?: { allowCustomProxy?: boolean; pinnedAddresses?: VerifiedAddress[] },
) {
  const urlStr = typeof url === "string" ? url : url.toString();
  const allowCustomProxy = extra?.allowCustomProxy ?? isPrivateAiEndpointsAllowed();
  const transport = await getProxyTransport(provider, urlStr, fetcher, allowCustomProxy);
  if (transport) {
    return transport.fetcher(url, {
      ...options,
      dispatcher: transport.dispatcher,
    } as RequestInit);
  }
  if (fetcher === fetch && extra?.pinnedAddresses?.length) {
    return fetchWithPinnedAddresses(urlStr, options, extra.pinnedAddresses);
  }
  return fetcher(url, options);
}

function waitForRetry(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timeout = setTimeout(done, delay);
    function done() {
      signal.removeEventListener("abort", abort);
      resolve();
    }
    function abort() {
      clearTimeout(timeout);
      reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function isOfficialAIRequest(value: unknown): boolean {
  const body = asRecord(value);
  return (
    body.provider === OFFICIAL_AI_PROVIDER ||
    body.modelType === OFFICIAL_AI_PROVIDER
  );
}

export function validateAIConnection(
  value: unknown,
  options?: { requirePdf?: boolean; requireNativePdf?: boolean }
): AIConnection {
  const body = asRecord(value);
  if (body.provider === OFFICIAL_AI_PROVIDER) {
    return resolveOfficialAIConnection(textValue(body.model), options);
  }
  const provider = AI_PROVIDERS.find((provider) => provider === body.provider);
  if (!provider) throw new ResumeImportError("invalidProvider");
  const preset = AI_PROVIDER_DEFINITIONS[provider];
  const protocol = preset.protocols.find(
    (protocol) => protocol === (body.protocol ?? preset.protocol),
  );
  if (!protocol) throw new ResumeImportError("invalidProvider");
  const apiKey = textValue(body.apiKey).trim();
  const model = textValue(body.model).trim();
  const baseUrl = textValue(body.baseUrl ?? preset.baseUrl)
    .trim()
    .replace(/\/+$/, "");
  if (
    !apiKey ||
    !model ||
    apiKey.length > 4096 ||
    model.length > 256 ||
    /[\r\n]/.test(apiKey)
  )
    throw new ResumeImportError("configRequired");
  if (!isValidBaseUrl(baseUrl)) throw new ResumeImportError("invalidEndpoint");
  return { provider, protocol, apiKey, model, baseUrl };
}

export interface AIGenerationInput {
  system: string;
  text: string;
  images?: string[];
  pdfFile?: {
    data: string;
    mimeType: "application/pdf";
    fileName: string;
  };
  json?: boolean;
  stream?: boolean;
  includeUsage?: boolean;
  disableThinking?: boolean;
  maxTokens?: number;
}

export function buildAIRequest(
  connection: AIConnection,
  input: AIGenerationInput,
) {
  const { protocol, model, apiKey } = connection;
  const { system, text, images = [], pdfFile, stream = false, json = false } = input;
  const maxTokens = Math.max(1, Math.min(input.maxTokens ?? 8192, 16384));
  const base = connection.baseUrl
    .replace(/\/+$/, "")
    .replace(/\/(chat\/completions|responses|messages)$/, "");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const imageData = (image: string) => {
    const [header, data] = image.split(",");
    return { mimeType: header.slice(5, -7), data };
  };
  if (protocol === "gemini") {
    headers["x-goog-api-key"] = apiKey;
    const method = stream ? "streamGenerateContent?alt=sse" : "generateContent";
    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: maxTokens,
    };
    if (json) {
      generationConfig.responseMimeType = "application/json";
    }
    return {
      url: `${base.replace(/\/v1(beta)?$/, "")}/v1beta/models/${encodeURIComponent(model.replace(/^models\//, ""))}:${method}`,
      headers,
      body: {
        systemInstruction: { parts: [{ text: system }] },
        contents: [
          {
            role: "user",
            parts: [
              { text },
              ...(pdfFile
                ? [{ inlineData: { mimeType: pdfFile.mimeType, data: pdfFile.data } }]
                : []),
              ...images.map((image) => ({ inlineData: imageData(image) })),
            ],
          },
        ],
        generationConfig,
      },
    };
  }
  if (protocol === "anthropic") {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
    return {
      url: `${base}/messages`,
      headers,
      body: {
        model,
        max_tokens: maxTokens,
        system,
        stream,
        messages: [
          {
            role: "user",
            content: [
              ...(pdfFile
                ? [
                    {
                      type: "document",
                      source: {
                        type: "base64",
                        media_type: pdfFile.mimeType,
                        data: pdfFile.data,
                      },
                    },
                  ]
                : []),
              ...images.map((image) => {
                const { mimeType, data } = imageData(image);
                return {
                  type: "image",
                  source: { type: "base64", media_type: mimeType, data },
                };
              }),
              { type: "text", text },
            ],
          },
        ],
      },
    };
  }
  headers.Authorization = `Bearer ${apiKey}`;
  if (protocol === "responses") {
    return {
      url: `${base}/responses`,
      headers,
      body: {
        model,
        max_output_tokens: maxTokens,
        instructions: system,
        store: false,
        stream,
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text },
              ...(pdfFile
                ? [
                    {
                      type: "input_file",
                      filename: pdfFile.fileName,
                      file_data: `data:${pdfFile.mimeType};base64,${pdfFile.data}`,
                    },
                  ]
                : []),
              ...images.map((image) => ({
                type: "input_image",
                image_url: image,
              })),
            ],
          },
        ],
      },
    };
  }
  const tokenLimitField = usesMaxCompletionTokens(connection.provider, model)
    ? { max_completion_tokens: maxTokens }
    : { max_tokens: maxTokens };

  return {
    url: `${base}/chat/completions`,
    headers,
    body: {
      model,
      ...tokenLimitField,
      stream,
      ...(stream && input.includeUsage
        ? { stream_options: { include_usage: true } }
        : {}),
      ...(connection.provider === "deepseek" &&
      input.disableThinking &&
      isOfficialDeepSeekEndpoint(connection.baseUrl)
        ? { thinking: { type: "disabled" } }
        : {}),
      messages: [
        { role: "system", content: system },
        {
          role: "user",
          content: images.length
            ? [
                { type: "text", text },
                ...images.map((image) => ({
                  type: "image_url",
                  image_url: { url: image },
                })),
              ]
            : text,
        },
      ],
    },
  };
}

export function upstreamErrorCode(status: number) {
  return status === 401
    ? "authenticationFailed"
    : status === 403
      ? "modelAccessDenied"
      : status === 429
        ? "rateLimited"
        : status === 413
          ? "requestTooLarge"
          : [400, 404, 422].includes(status)
            ? "modelOrEndpointError"
            : "upstreamError";
}

function checkFinishReason(reason: unknown) {
  if (["MAX_TOKENS", "max_tokens", "length"].includes(textValue(reason)))
    throw new ResumeImportError("truncatedOutput", 502);
  if (
    [
      "SAFETY",
      "RECITATION",
      "BLOCKLIST",
      "PROHIBITED_CONTENT",
      "refusal",
      "content_filter",
    ].includes(textValue(reason))
  )
    throw new ResumeImportError("refused", 422);
}

export function readAIOutput(protocol: AIProtocol, value: unknown): string {
  const data = asRecord(value);
  let text = "";
  if (protocol === "gemini") {
    const candidate = asRecord(list(data.candidates)[0]);
    checkFinishReason(candidate.finishReason);
    if (asRecord(data.promptFeedback).blockReason)
      throw new ResumeImportError("refused", 422);
    text = list(asRecord(candidate.content).parts)
      .map(asRecord)
      .filter((part) => !part.thought)
      .map((part) => textValue(part.text))
      .join("");
  } else if (protocol === "anthropic") {
    checkFinishReason(data.stop_reason);
    text = list(data.content)
      .map(asRecord)
      .filter((part) => part.type === "text")
      .map((part) => textValue(part.text))
      .join("");
  } else if (protocol === "responses") {
    if (data.status === "incomplete")
      throw new ResumeImportError("truncatedOutput", 502);
    if (data.status === "failed" || data.error)
      throw new ResumeImportError("upstreamError", 502);
    const parts = list(data.output)
      .map(asRecord)
      .filter((item) => item.type === "message")
      .flatMap((item) => list(item.content))
      .map(asRecord);
    if (parts.some((part) => part.type === "refusal"))
      throw new ResumeImportError("refused", 422);
    text = parts
      .filter((part) => part.type === "output_text")
      .map((part) => textValue(part.text))
      .join("");
  } else {
    const choice = asRecord(list(data.choices)[0]);
    checkFinishReason(choice.finish_reason);
    const message = asRecord(choice.message);
    if (message.refusal) throw new ResumeImportError("refused", 422);
    text = textValue(message.content);
  }
  if (!text.trim()) throw new ResumeImportError("emptyOutput", 502);
  return text;
}

export async function fetchAI(
  connection: AIConnection,
  input: AIGenerationInput,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  includeUpstreamError = false,
  options?: { allowPrivate?: boolean },
) {
  const request = buildAIRequest(connection, input);
  const allowPrivate = options?.allowPrivate ?? isPrivateAiEndpointsAllowed();
  const usingBuiltinProxy =
    Boolean(getProxyUrl()) &&
    PROXY_ELIGIBLE_PROVIDERS.has(connection.provider) &&
    isBuiltInProxyHost(request.url);
  const verifiedAddresses = await assertPublicEndpointUrl(request.url, {
    resolveDns: fetcher === fetch && !usingBuiltinProxy,
    allowPrivate,
  });
  const body = JSON.stringify(request.body);
  let response: Response | undefined;
  for (let attempt = 0; attempt <= UPSTREAM_RETRY_DELAYS_MS.length; attempt++) {
    try {
      response = await fetchAIProvider(
        connection.provider,
        request.url,
        {
          method: "POST",
          headers: request.headers,
          body,
          signal,
          redirect: "manual",
        },
        fetcher,
        {
          allowCustomProxy: allowPrivate,
          pinnedAddresses: verifiedAddresses,
        },
      );
    } catch (error) {
      console.error("[ai-provider] Network request failed", {
        provider: connection.provider,
        model: connection.model,
        error:
          error instanceof Error
            ? `${error.name}: ${error.message}`
            : "Unknown error",
      });
      if (
        error instanceof Error &&
        ["TimeoutError", "AbortError"].includes(error.name)
      )
        throw error;
      throw new ResumeImportError("networkError", 502);
    }
    if (
      response.ok ||
      !RETRYABLE_UPSTREAM_STATUSES.has(response.status) ||
      attempt === UPSTREAM_RETRY_DELAYS_MS.length
    )
      break;

    console.warn("[ai-provider] Retrying a transient upstream failure", {
      provider: connection.provider,
      model: connection.model,
      upstreamStatus: response.status,
      attempt: attempt + 1,
    });
    await response.body?.cancel();
    await waitForRetry(UPSTREAM_RETRY_DELAYS_MS[attempt], signal);
  }
  if (!response) throw new ResumeImportError("networkError", 502);
  if (!response.ok) {
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw new ResumeImportError("modelOrEndpointError", 502);
    }
    const code = upstreamErrorCode(response.status);
    console.error("[ai-provider] Upstream request failed", {
      provider: connection.provider,
      model: connection.model,
      upstreamStatus: response.status,
      requestId:
        response.headers.get("x-request-id") ??
        response.headers.get("x-goog-request-id") ??
        undefined,
    });
    if (includeUpstreamError) {
      const upstream = await readUpstreamError(response, [connection.apiKey, input.system, input.text]);
      throw new ResumeImportError(code, response.status >= 400 ? response.status : 502, upstream);
    }
    await response.body?.cancel();
    throw new ResumeImportError(
      code,
      response.status >= 500 ? 502 : response.status,
    );
  }
  return response;
}

export function readStreamDelta(protocol: AIProtocol, value: unknown): string {
  const data = asRecord(value);
  if (data.error || data.type === "error")
    throw new ResumeImportError("upstreamError", 502);
  if (protocol === "chat-completions") {
    const choice = asRecord(list(data.choices)[0]);
    checkFinishReason(choice.finish_reason);
    return textValue(asRecord(choice.delta).content);
  }
  if (protocol === "anthropic") {
    const delta = asRecord(data.delta);
    checkFinishReason(delta.stop_reason);
    return delta.type === "text_delta" ? textValue(delta.text) : "";
  }
  if (protocol === "responses") {
    if (data.type === "response.failed")
      throw new ResumeImportError("upstreamError", 502);
    if (data.type === "response.incomplete")
      throw new ResumeImportError("truncatedOutput", 502);
    return data.type === "response.output_text.delta"
      ? textValue(data.delta)
      : "";
  }
  const candidate = asRecord(list(data.candidates)[0]);
  checkFinishReason(candidate.finishReason);
  if (asRecord(data.promptFeedback).blockReason)
    throw new ResumeImportError("refused", 422);
  return list(asRecord(candidate.content).parts)
    .map(asRecord)
    .filter((part) => !part.thought)
    .map((part) => textValue(part.text))
    .join("");
}

/** Decode SSE events across arbitrary byte boundaries, including CRLF and a final event without a newline. */
export async function* textDeltas(
  body: ReadableStream<Uint8Array>,
  protocol: AIProtocol,
  onRawEvent?: (payload: unknown) => void,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let dataLines: string[] = [];
  let eventChars = 0;
  const flush = () => {
    const data = dataLines.join("\n");
    dataLines = [];
    eventChars = 0;
    if (!data || data === "[DONE]") return "";
    const parsed = JSON.parse(data);
    onRawEvent?.(parsed);
    return readStreamDelta(protocol, parsed);
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += done
        ? decoder.decode()
        : decoder.decode(value, { stream: true });
      if (done && pending && !pending.endsWith("\n")) pending += "\n";
      let end: number;
      while ((end = pending.indexOf("\n")) >= 0) {
        if (end > MAX_SSE_LINE_CHARS) {
          throw new ResumeImportError("invalidOutput", 502);
        }
        const line = pending.slice(0, end).replace(/\r$/, "");
        pending = pending.slice(end + 1);
        if (!line) {
          const delta = flush();
          if (delta) yield delta;
        } else if (line.startsWith("data:")) {
          const piece = line.slice(5).replace(/^ /, "");
          eventChars += piece.length + 1;
          if (eventChars > MAX_SSE_EVENT_CHARS) {
            throw new ResumeImportError("invalidOutput", 502);
          }
          dataLines.push(piece);
        }
      }
      if (pending.length > MAX_SSE_LINE_CHARS) {
        throw new ResumeImportError("invalidOutput", 502);
      }
      if (done) break;
    }
    const delta = flush();
    if (delta) yield delta;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createTextStream(
  body: ReadableStream<Uint8Array>,
  protocol: AIProtocol,
  abort: AbortController,
  options?: {
    onRawEvent?: (payload: unknown) => void;
    onComplete?: (stats: { emittedChars: number }) => void;
  },
) {
  let completed = false;
  let emittedChars = 0;
  const notifyComplete = () => {
    if (completed) return;
    completed = true;
    try {
      options?.onComplete?.({ emittedChars });
    } catch (error) {
      console.error("[ai-provider] Stream onComplete hook failed:", error);
    }
  };
  const iterator = textDeltas(body, protocol, options?.onRawEvent);
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) {
          notifyComplete();
          controller.close();
        } else {
          emittedChars += next.value.length;
          controller.enqueue(encoder.encode(next.value));
        }
      } catch (error) {
        notifyComplete();
        controller.error(error);
        abort.abort();
      }
    },
    async cancel() {
      notifyComplete();
      abort.abort();
      await iterator.return(undefined);
    },
  });
}
