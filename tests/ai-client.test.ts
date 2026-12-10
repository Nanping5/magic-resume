import assert from "node:assert/strict";
import { test } from "node:test";
import { createModelProfile } from "../src/config/ai-models";
import { fetchAIClient } from "../src/lib/ai-client";

test("fetchAIClient forwards requests and returns the response untouched", async () => {
  const connection = { ...createModelProfile("openai", "openai"), apiKey: "sk-test-key" };
  const expected = Response.json({ code: "authenticationFailed" }, { status: 401 });
  const response = await fetchAIClient(connection, "/api/ai-test", { method: "POST" }, async () => expected);
  assert.equal(response, expected);
  assert.deepEqual(await response.json(), { code: "authenticationFailed" });
});

test("fetchAIClient forwards abort signals and request init options", async () => {
  const connection = { ...createModelProfile("deepseek", "deepseek"), apiKey: "sk-ds-key" };
  const abort = new AbortController();
  let capturedSignal: AbortSignal | null | undefined;
  const response = await fetchAIClient(
    connection,
    "/api/polish",
    { method: "POST", signal: abort.signal },
    async (_url, init) => {
      capturedSignal = init?.signal;
      return new Response("ok", { status: 200 });
    },
  );
  assert.equal(capturedSignal, abort.signal);
  assert.equal(await response.text(), "ok");
});
