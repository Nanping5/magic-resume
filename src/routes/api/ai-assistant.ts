import { createFileRoute } from "@tanstack/react-router";
import { handleAIAssistantRequest } from "@/lib/server/ai-assistant";
import { getRateLimitPolicies } from "@/lib/server/rate-limit";
import { withAuthenticatedRoute } from "@/lib/server/route-auth";

export const Route = createFileRoute("/api/ai-assistant")({
  server: {
    handlers: {
      POST: ({ request }) =>
        withAuthenticatedRoute(request, getRateLimitPolicies().ai, ({ user }) =>
          handleAIAssistantRequest(request, fetch, { userId: user.id })
        ),
    },
  },
});
