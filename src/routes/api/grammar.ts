import { createFileRoute } from "@tanstack/react-router";
import { handleTextRequest } from "@/lib/server/ai-text";
import { enforceRateLimit, getRateLimitPolicies } from "@/lib/server/rate-limit";

export const Route = createFileRoute("/api/grammar")({
  server: {
    handlers: {
      POST: ({ request }) =>
        enforceRateLimit(request, getRateLimitPolicies().ai) ??
        handleTextRequest(request, "grammar"),
    },
  },
});
