import { createFileRoute } from "@tanstack/react-router";
import { handlePdfExportRequest } from "@/lib/server/pdf-export";
import {
  enforceRateLimit,
  getRateLimitPolicies,
} from "@/lib/server/rate-limit";

export const Route = createFileRoute("/api/export-pdf")({
  server: {
    handlers: {
      POST: ({ request }) =>
        enforceRateLimit(request, getRateLimitPolicies().pdfExport) ??
        handlePdfExportRequest(request),
    },
  },
});
