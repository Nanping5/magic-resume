import { createFileRoute } from "@tanstack/react-router";
import { handleModelsRequest } from "@/lib/server/ai-models";
import { enforceRateLimit, getRateLimitPolicies } from "@/lib/server/rate-limit";

export const Route = createFileRoute("/api/models")({
  server: {
    handlers: {
      POST: ({ request }) =>
        enforceRateLimit(request, getRateLimitPolicies().ai) ??
        handleModelsRequest(request),
    },
  },
});
