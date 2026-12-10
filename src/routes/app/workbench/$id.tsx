import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import WorkbenchPage from "@/app/app/workbench/[id]/page";
import { useResumeStore } from "@/store/useResumeStore";
import { preloadFontFamily } from "@/utils/fonts";
import { loadRichTextEditor } from "@/lib/loadRichTextEditor";
import { useTranslations } from "@/i18n/compat/client";
import { Button } from "@/components/ui/button";
import { AuthGuard } from "@/components/auth/AuthGuard";
import { useRouter } from "@/lib/navigation";

export const Route = createFileRoute("/app/workbench/$id")({
  head: () => ({
    meta: [
      { title: "编辑简历 - Nam简历" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  ssr: false,
  loader: async () => {
    await loadRichTextEditor();
  },
  pendingMs: 0,
  pendingMinMs: 0,
  pendingComponent: WorkbenchLoading,
  errorComponent: WorkbenchLoadError,
  component: WorkbenchRouteGuard,
});

function WorkbenchLoading() {
  const t = useTranslations();
  return (
    <div
      role="status"
      className="min-h-dvh flex items-center justify-center text-muted-foreground"
    >
      {t("common.editorLoading")}
    </div>
  );
}

function WorkbenchLoadError() {
  const t = useTranslations();
  return (
    <div
      role="alert"
      className="min-h-dvh flex flex-col gap-4 items-center justify-center p-6 text-center"
    >
      <p>{t("common.editorLoadFailed")}</p>
      <Button onClick={() => window.location.reload()}>
        {t("common.reloadEditor")}
      </Button>
    </div>
  );
}

function WorkbenchRouteGuard() {
  return (
    <AuthGuard>
      <WorkbenchRoutePage />
    </AuthGuard>
  );
}

function WorkbenchRoutePage() {
  const { id } = Route.useParams();
  const t = useTranslations("auth");
  const router = useRouter();
  const resume = useResumeStore((state) => state.resumes[id]);
  const isLoaded = useResumeStore((state) => state.isLoaded);
  const setActiveResume = useResumeStore((state) => state.setActiveResume);
  const loadResumeById = useResumeStore((state) => state.loadResumeById);
  const fontFamily = resume?.globalSettings?.fontFamily;
  const [loadState, setLoadState] = useState<"idle" | "loading" | "notFound" | "error">("idle");
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoadState("idle");

    if (useResumeStore.getState().resumes[id]) {
      setActiveResume(id);
      return;
    }

    setLoadState("loading");
    void loadResumeById(id).then((result) => {
      if (cancelled) return;
      if (result.status === "loaded") {
        setActiveResume(id);
        setLoadState("idle");
      } else if (result.status === "notFound") {
        setLoadState("notFound");
      } else {
        setLoadState("error");
      }
    });

    return () => {
      cancelled = true;
    };
  }, [id, retryNonce, setActiveResume, loadResumeById]);

  useEffect(() => {
    if (!resume) return;
    setActiveResume(id);
    void preloadFontFamily(fontFamily).catch((error) => {
      console.warn("Failed to preload resume font:", error);
    });
  }, [id, resume, fontFamily, setActiveResume]);

  if (!resume && (loadState === "loading" || (!isLoaded && loadState === "idle"))) {
    return (
      <div
        role="status"
        className="min-h-dvh flex flex-col items-center justify-center gap-3 text-muted-foreground"
      >
        <Loader2 className="h-6 w-6 animate-spin" />
        <p className="text-sm">{t("loadingResumes")}</p>
      </div>
    );
  }

  if (!resume && loadState === "error") {
    return (
      <div
        role="alert"
        className="min-h-dvh flex flex-col items-center justify-center gap-4 p-6 text-center"
      >
        <p className="text-base text-muted-foreground">{t("resumeLoadFailed")}</p>
        <div className="flex items-center gap-3">
          <Button onClick={() => setRetryNonce((n) => n + 1)}>
            {t("retryLoadResume")}
          </Button>
          <Button
            variant="outline"
            onClick={() => router.push("/app/dashboard/resumes")}
          >
            {t("backToResumes")}
          </Button>
        </div>
      </div>
    );
  }

  if (!resume) {
    return (
      <div
        role="alert"
        className="min-h-dvh flex flex-col items-center justify-center gap-4 p-6 text-center"
      >
        <p className="text-base text-muted-foreground">{t("resumeNotFound")}</p>
        <Button onClick={() => router.push("/app/dashboard/resumes")}>
          {t("backToResumes")}
        </Button>
      </div>
    );
  }

  return <WorkbenchPage />;
}
