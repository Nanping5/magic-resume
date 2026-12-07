import { createFileRoute } from "@tanstack/react-router";
import { handleOfficialAIStatusRequest } from "@/lib/server/official-ai";

export const Route = createFileRoute("/api/ai-official/status")({
  server: {
    handlers: {
      GET: () => handleOfficialAIStatusRequest(),
    },
  },
});
