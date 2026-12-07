import { createFileRoute } from "@tanstack/react-router";
import { handleMeRequest } from "@/lib/server/auth";

export const Route = createFileRoute("/api/auth/me")({
  server: {
    handlers: {
      GET: ({ request }) => handleMeRequest(request),
    },
  },
});
