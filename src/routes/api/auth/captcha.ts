import { createFileRoute } from "@tanstack/react-router";
import { handleCaptchaRequest } from "@/lib/server/auth";

export const Route = createFileRoute("/api/auth/captcha")({
  server: {
    handlers: {
      GET: ({ request }) => handleCaptchaRequest(request),
    },
  },
});
