import { createFileRoute } from "@tanstack/react-router";
import { handleCreateResume, handleListResumes } from "@/lib/server/resumes";

export const Route = createFileRoute("/api/resumes/")({
  server: {
    handlers: {
      GET: ({ request }) => handleListResumes(request),
      POST: ({ request }) => handleCreateResume(request),
    },
  },
});
