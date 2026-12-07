import { createFileRoute } from "@tanstack/react-router";
import { handleModelCapabilitiesRequest } from "@/lib/server/model-capabilities";
import { getRateLimitPolicies } from "@/lib/server/rate-limit";
import { withAuthenticatedRoute } from "@/lib/server/route-auth";

export const Route = createFileRoute("/api/model-capabilities")({
  server: {
    handlers: {
      POST: ({ request }) =>
        withAuthenticatedRoute(request, getRateLimitPolicies().ai, () =>
          handleModelCapabilitiesRequest(request)
        ),
    },
  },
});
