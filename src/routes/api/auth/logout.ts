import { createFileRoute } from "@tanstack/react-router";
import { handleLogoutRequest } from "@/lib/server/auth";

export const Route = createFileRoute("/api/auth/logout")({
  server: {
    handlers: {
      POST: ({ request }) => handleLogoutRequest(request),
    },
  },
});
