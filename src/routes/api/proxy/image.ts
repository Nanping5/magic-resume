import { createFileRoute } from "@tanstack/react-router";
import { handleImageProxyRequest } from "@/lib/server/image-proxy";
import { getRateLimitPolicies } from "@/lib/server/rate-limit";
import { withAuthenticatedRoute } from "@/lib/server/route-auth";

export const Route = createFileRoute("/api/proxy/image")({
  server: {
    handlers: {
      GET: ({ request }) =>
        withAuthenticatedRoute(request, getRateLimitPolicies().imageProxy, () =>
          handleImageProxyRequest(request)
        ),
    },
  },
});
