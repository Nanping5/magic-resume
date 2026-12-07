import { createFileRoute } from "@tanstack/react-router";
import { handleOfficialAIStatusRequest } from "@/lib/server/official-ai";
import { getRateLimitPolicies } from "@/lib/server/rate-limit";
import { withAuthenticatedRoute } from "@/lib/server/route-auth";

export const Route = createFileRoute("/api/ai-official/status")({
  server: {
    handlers: {
      GET: ({ request }) =>
        withAuthenticatedRoute(request, getRateLimitPolicies().authMe, ({ user }) =>
          handleOfficialAIStatusRequest(user.id)
        ),
    },
  },
});
