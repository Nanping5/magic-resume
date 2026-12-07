import { createFileRoute } from "@tanstack/react-router";
import { handleModelCapabilitiesRequest } from "@/lib/server/model-capabilities";
import { enforceRateLimit, getRateLimitPolicies } from "@/lib/server/rate-limit";

export const Route = createFileRoute("/api/model-capabilities")({
  server: {
    handlers: {
      POST: ({ request }) =>
        enforceRateLimit(request, getRateLimitPolicies().ai) ??
        handleModelCapabilitiesRequest(request),
    },
  },
});
