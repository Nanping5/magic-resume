import { createFileRoute, Outlet } from "@tanstack/react-router";
import DashboardLayout from "@/app/app/dashboard/client";
import { useEffect } from "react";
import { preloadRichTextEditor } from "@/lib/loadRichTextEditor";
import { AuthGuard } from "@/components/auth/AuthGuard";

export const Route = createFileRoute("/app/dashboard")({
  head: () => ({
    meta: [
      { title: "工作台 - Nam简历" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  ssr: false,
  component: DashboardRouteLayout,
});

function DashboardRouteLayout() {
  useEffect(() => {
    preloadRichTextEditor();
  }, []);

  return (
    <AuthGuard>
      <DashboardLayout>
        <Outlet />
      </DashboardLayout>
    </AuthGuard>
  );
}
