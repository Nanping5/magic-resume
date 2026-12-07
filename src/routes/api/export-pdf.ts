import { createFileRoute } from "@tanstack/react-router";
import { handlePdfExportRequest } from "@/lib/server/pdf-export";
import { getRateLimitPolicies } from "@/lib/server/rate-limit";
import { withAuthenticatedRoute } from "@/lib/server/route-auth";

export const Route = createFileRoute("/api/export-pdf")({
  server: {
    handlers: {
      POST: ({ request }) =>
        withAuthenticatedRoute(request, getRateLimitPolicies().pdfExport, () =>
          handlePdfExportRequest(request)
        ),
    },
  },
});
