import { createFileRoute } from "@tanstack/react-router";
import { handleResumeImport } from "@/lib/server/resume-import";
import { enforceRateLimit, getRateLimitPolicies } from "@/lib/server/rate-limit";

export const Route = createFileRoute("/api/resume-import")({
  server: {
    handlers: {
      POST: ({ request }) =>
        enforceRateLimit(request, getRateLimitPolicies().ai) ??
        handleResumeImport(request),
    },
  },
});
