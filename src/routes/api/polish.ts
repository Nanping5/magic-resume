import { createFileRoute } from "@tanstack/react-router";
import { handleTextRequest } from "@/lib/server/ai-text";
import { getRateLimitPolicies } from "@/lib/server/rate-limit";
import { withAuthenticatedRoute } from "@/lib/server/route-auth";

export const Route = createFileRoute("/api/polish")({
  server: {
    handlers: {
      POST: ({ request }) =>
        withAuthenticatedRoute(request, getRateLimitPolicies().ai, ({ user }) =>
          handleTextRequest(request, "polish", fetch, { userId: user.id })
        ),
    },
  },
});
