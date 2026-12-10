import { createFileRoute } from "@tanstack/react-router";
import { authenticateRequest } from "@/lib/server/auth";
import { enforceRateLimit, getRateLimitPolicies } from "@/lib/server/rate-limit";
import { handleSchoolLogoSearch } from "@/lib/server/school-logos";

export const Route = createFileRoute("/api/school-logos")({
  server: {
    handlers: {
      GET: ({ request }) => {
        const auth = authenticateRequest(request);
        const rateLimited = enforceRateLimit(
          request,
          getRateLimitPolicies().schoolLogos,
          auth?.user.id
        );
        if (rateLimited) return rateLimited;
        return handleSchoolLogoSearch(request);
      },
    },
  },
});
