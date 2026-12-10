import React, { useEffect, useState } from "react";
import { useTranslations } from "@/i18n/compat/client";
import {
  ArrowLeft,
  Cloud,
  CloudOff,
  Loader2,
  Edit2,
  Sparkles,
  Undo2,
  Redo2,
} from "lucide-react";
import { motion } from "framer-motion";
import { useRouter } from "@/lib/navigation";
import { Input } from "@/components/ui/input";
import PdfExport from "../shared/PdfExport";
import { useResumeStore } from "@/store/useResumeStore";
import { useAIAssistantStore } from "@/store/useAIAssistantStore";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";

const LazyAIAssistantWindow = React.lazy(() =>
  import("./assistant/AIAssistantWindow").then((mod) => ({
    default: mod.AIAssistantWindow,
  }))
);

interface EditorHeaderProps {
  isMobile?: boolean;
}

export function EditorHeader({ isMobile }: EditorHeaderProps) {
  const resumeId = useResumeStore((state) => state.activeResume?.id);
  const resumeTitle = useResumeStore((state) => state.activeResume?.title);
  const updateResumeTitle = useResumeStore((state) => state.updateResumeTitle);
  const undo = useResumeStore((state) => state.undo);
  const redo = useResumeStore((state) => state.redo);
  const hasUndo = useResumeStore((state) =>
    Boolean(
      state.activeResumeId &&
        (state.history[state.activeResumeId]?.length ?? 0) > 0
    )
  );
  const hasRedo = useResumeStore((state) =>
    Boolean(
      state.activeResumeId &&
        (state.future[state.activeResumeId]?.length ?? 0) > 0
    )
  );
  const isAssistantOpen = useAIAssistantStore((state) => state.isOpen);
  const openAssistant = useAIAssistantStore((state) => state.openAssistant);
  const syncResumeContext = useAIAssistantStore(
    (state) => state.syncResumeContext
  );
  const pendingSuggestionsCount = useAIAssistantStore(
    (state) =>
      state.result?.suggestions.filter((s) => s.status === "pending").length ?? 0
  );
  const router = useRouter();
  const t = useTranslations();
  const undoLabel = t("richEditor.undo");
  const redoLabel = t("richEditor.redo");
  const untitledLabel = t("dashboard.resumes.untitled");
  const [titleDraft, setTitleDraft] = useState(resumeTitle ?? "");

  useEffect(() => {
    setTitleDraft(resumeTitle ?? "");
  }, [resumeId, resumeTitle]);

  const commitTitleDraft = () => {
    const nextTitle = titleDraft.trim() || untitledLabel;
    if (nextTitle !== titleDraft) {
      setTitleDraft(nextTitle);
    }
    if (nextTitle !== (resumeTitle ?? "")) {
      updateResumeTitle(nextTitle);
    }
  };

  const syncStatus = useResumeStore((state) => state.syncStatus);
  const syncError = useResumeStore((state) => state.syncError);
  const retryCloudSync = useResumeStore((state) => state.retryCloudSync);

  const knownSyncErrorCodes = new Set([
    "conflict",
    "resumeLimitReached",
    "payloadTooLarge",
    "storageQuotaExceeded",
  ]);
  const syncErrorMessage =
    syncStatus === "error"
      ? syncError && knownSyncErrorCodes.has(syncError)
        ? t(`previewDock.cloudSync.errors.${syncError}`)
        : syncError || t("previewDock.cloudSync.error")
      : null;

  useEffect(() => {
    syncResumeContext(resumeId ?? null);
  }, [resumeId, syncResumeContext]);

  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) {
        return false;
      }

      return (
        target.isContentEditable ||
        target.closest("[contenteditable='true']") ||
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      );
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const isModifierPressed = event.metaKey || event.ctrlKey;
      if (!isModifierPressed || isEditableTarget(event.target)) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
        return;
      }

      if (key === "y" || (key === "z" && event.shiftKey)) {
        event.preventDefault();
        redo();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [undo, redo]);

  return (
    <motion.header
      className={`sticky top-0 z-10 shrink-0 border-b bg-background ${
        isMobile ? "h-12 [@media(min-height:500px)]:h-14" : "h-16"
      }`}
      initial={{ y: -100 }}
      animate={{ y: 0 }}
    >
      {isMobile ? (
        <div className="flex h-full items-center justify-between gap-1.5 px-2.5 sm:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              onClick={() => router.push("/app/dashboard/resumes")}
              aria-label={t("common.title")}
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>

            <div className="relative flex min-w-0 flex-1 max-w-[200px] sm:max-w-[260px] items-center group">
              <Input
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={commitTitleDraft}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  }
                }}
                className="h-8 w-full min-w-0 bg-muted/30 border-transparent hover:bg-muted/60 focus:bg-background transition-colors px-2 py-1 pr-6 text-xs sm:text-sm shadow-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:border-border rounded-md font-medium text-foreground/90 hover:text-foreground"
                placeholder={untitledLabel}
                aria-label={untitledLabel}
              />
              <Edit2 className="w-3 h-3 absolute right-2 text-muted-foreground/40 pointer-events-none" />
            </div>

            <button
              type="button"
              onClick={() => {
                if (syncStatus === "error") {
                  if (syncError === "conflict") {
                    window.location.reload();
                  } else {
                    void retryCloudSync();
                  }
                }
              }}
              aria-label={
                syncStatus === "saving"
                  ? t("previewDock.cloudSync.saving")
                  : syncStatus === "error"
                    ? syncErrorMessage || t("previewDock.cloudSync.error")
                    : t("previewDock.cloudSync.saved")
              }
              title={
                syncStatus === "saving"
                  ? t("previewDock.cloudSync.saving")
                  : syncStatus === "error"
                    ? syncErrorMessage || t("previewDock.cloudSync.error")
                    : t("previewDock.cloudSync.saved")
              }
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${
                syncStatus === "error"
                  ? "cursor-pointer text-red-600 hover:bg-red-100/50 dark:text-red-400 dark:hover:bg-red-900/30"
                  : syncStatus === "saving"
                    ? "text-muted-foreground"
                    : "text-emerald-600/90 dark:text-emerald-400/90"
              }`}
            >
              {syncStatus === "saving" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : syncStatus === "error" ? (
                <CloudOff className="w-3.5 h-3.5" />
              ) : (
                <Cloud className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={undo}
              disabled={!hasUndo}
              aria-label={undoLabel}
            >
              <Undo2 className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={redo}
              disabled={!hasRedo}
              aria-label={redoLabel}
            >
              <Redo2 className="h-4 w-4" />
            </Button>
            <PdfExport compact />
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between px-6 h-full pr-2">
          <div className="flex items-center space-x-4 scrollbar-hide">
            <motion.button
              type="button"
              className="flex items-center space-x-2 shrink-0 cursor-pointer bg-transparent border-0 p-0"
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={() => {
                router.push("/app/dashboard/resumes");
              }}
            >
              <span className="text-lg font-semibold">{t("common.title")}</span>
            </motion.button>

            <span className="text-muted-foreground/30 hidden md:inline-block font-light">/</span>

            <div className="relative hidden md:flex items-center group">
              <Input
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={commitTitleDraft}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  }
                }}
                className="w-56 text-sm h-8 bg-muted/30 border-transparent hover:bg-muted/60 focus:bg-background transition-colors px-2.5 py-1 pr-8 shadow-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:border-border rounded-md font-medium text-foreground/90 hover:text-foreground"
                placeholder={untitledLabel}
                aria-label={untitledLabel}
              />
              <Edit2 className="w-3.5 h-3.5 absolute right-2.5 text-muted-foreground/40 pointer-events-none transition-colors group-hover:text-muted-foreground/80" />
            </div>

            {/* Cloud Sync Status Badge */}
            <TooltipProvider delayDuration={100}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => {
                      if (syncStatus === "error") {
                        if (syncError === "conflict") {
                          window.location.reload();
                        } else {
                          void retryCloudSync();
                        }
                      }
                    }}
                    className={`hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ml-2 ${
                      syncStatus === "error"
                        ? "cursor-pointer text-red-600 hover:bg-red-100/50 dark:text-red-400 dark:hover:bg-red-900/30"
                        : syncStatus === "saving"
                          ? "text-muted-foreground"
                          : "text-emerald-600/90 dark:text-emerald-400/90"
                    }`}
                  >
                    {syncStatus === "saving" ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>{t("previewDock.cloudSync.saving")}</span>
                      </>
                    ) : syncStatus === "error" ? (
                      <>
                        <CloudOff className="w-3.5 h-3.5" />
                        <span>{t("previewDock.cloudSync.error")}</span>
                      </>
                    ) : (
                      <>
                        <Cloud className="w-3.5 h-3.5" />
                        <span>{t("previewDock.cloudSync.saved")}</span>
                      </>
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={8} className="max-w-[260px]">
                  <span className="text-xs">
                    {syncErrorMessage || t("previewDock.cloudSync.bannerDescription")}
                  </span>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>

          <div className="flex items-center space-x-3">
            <div className="hidden md:flex items-center gap-1">
              <TooltipProvider delayDuration={100}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      onClick={undo}
                      disabled={!hasUndo}
                      aria-label={undoLabel}
                    >
                      <Undo2 className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{undoLabel}</TooltipContent>
                </Tooltip>
              </TooltipProvider>
              <TooltipProvider delayDuration={100}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      onClick={redo}
                      disabled={!hasRedo}
                      aria-label={redoLabel}
                    >
                      <Redo2 className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{redoLabel}</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
            {pendingSuggestionsCount > 0 && !isAssistantOpen && (
              <button
                type="button"
                className="hidden md:flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/15 transition-colors cursor-pointer"
                onClick={() => openAssistant()}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>
                  {t("aiAssistant.pendingBadge", { count: pendingSuggestionsCount })}
                </span>
              </button>
            )}

            <div className="md:flex items-center ">
              <PdfExport />
            </div>
          </div>
        </div>
      )}
      {(isAssistantOpen || pendingSuggestionsCount > 0) && (
        <React.Suspense fallback={null}>
          <LazyAIAssistantWindow />
        </React.Suspense>
      )}
    </motion.header>
  );
}
