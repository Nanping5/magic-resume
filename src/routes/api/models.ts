import { createFileRoute } from "@tanstack/react-router";
import { handleModelsRequest } from "@/lib/server/ai-models";
import { getRateLimitPolicies } from "@/lib/server/rate-limit";
import { withAuthenticatedRoute } from "@/lib/server/route-auth";

export const Route = createFileRoute("/api/models")({
  server: {
    handlers: {
      POST: ({ request }) =>
        withAuthenticatedRoute(request, getRateLimitPolicies().ai, () =>
          handleModelsRequest(request)
        ),
    },
  },
});
