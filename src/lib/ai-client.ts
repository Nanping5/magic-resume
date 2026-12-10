import type { AIConnection } from "@/config/ai-models";

/** Shared client boundary; request bodies and error rendering stay with callers. */
export async function fetchAIClient(
  _connection: Pick<AIConnection, "provider" | "apiKey">,
  url: string,
  options: RequestInit,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  return fetcher(url, options);
}
