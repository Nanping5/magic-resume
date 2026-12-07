import { createFileRoute } from "@tanstack/react-router";
import { handleResumeImport } from "@/lib/server/resume-import";
import { getRateLimitPolicies } from "@/lib/server/rate-limit";
import { withAuthenticatedRoute } from "@/lib/server/route-auth";

export const Route = createFileRoute("/api/resume-import")({
  server: {
    handlers: {
      POST: ({ request }) =>
        withAuthenticatedRoute(request, getRateLimitPolicies().ai, ({ user }) =>
          handleResumeImport(request, fetch, { userId: user.id })
        ),
    },
  },
});
