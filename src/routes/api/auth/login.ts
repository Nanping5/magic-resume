import { createFileRoute } from "@tanstack/react-router";
import { handleLoginRequest } from "@/lib/server/auth";

export const Route = createFileRoute("/api/auth/login")({
  server: {
    handlers: {
      POST: ({ request }) => handleLoginRequest(request),
    },
  },
});
