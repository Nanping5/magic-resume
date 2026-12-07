import { createFileRoute } from "@tanstack/react-router";
import { handleAIAssistantRequest } from "@/lib/server/ai-assistant";
import {
  enforceRateLimit,
  getRateLimitPolicies,
} from "@/lib/server/rate-limit";

export const Route = createFileRoute("/api/ai-assistant")({
  server: {
    handlers: {
      POST: ({ request }) =>
        enforceRateLimit(request, getRateLimitPolicies().ai) ??
        handleAIAssistantRequest(request),
    },
  },
});
