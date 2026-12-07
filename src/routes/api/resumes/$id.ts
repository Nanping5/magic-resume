import { createFileRoute } from "@tanstack/react-router";
import {
  handleDeleteResume,
  handleGetResume,
  handleUpdateResume,
} from "@/lib/server/resumes";

export const Route = createFileRoute("/api/resumes/$id")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleGetResume(request, params.id),
      PUT: ({ request, params }) => handleUpdateResume(request, params.id),
      DELETE: ({ request, params }) => handleDeleteResume(request, params.id),
    },
  },
});
