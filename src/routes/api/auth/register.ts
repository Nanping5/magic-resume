import { createFileRoute } from "@tanstack/react-router";
import { handleRegisterRequest } from "@/lib/server/auth";

export const Route = createFileRoute("/api/auth/register")({
  server: {
    handlers: {
      POST: ({ request }) => handleRegisterRequest(request),
    },
  },
});
