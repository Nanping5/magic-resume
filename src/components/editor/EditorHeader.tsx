import React, { useEffect, useState } from "react";
import { useTranslations } from "@/i18n/compat/client";
import {
  AlertCircle,
  Cloud,
  CloudOff,
  Loader2,
  Edit2,
  Undo2,
  Redo2,
} from "lucide-react";
import { motion } from "framer-motion";
import { useRouter } from "@/lib/navigation";
import { Input } from "@/components/ui/input";
import PdfExport from "../shared/PdfExport";
import { useResumeStore } from "@/store/useResumeStore";
import { useGrammarStore } from "@/store/useGrammarStore";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";

const LazyGrammarCheckDrawer = React.lazy(() =>
  import("./grammar/GrammarCheckDrawer").then((mod) => ({
    default: mod.GrammarCheckDrawer,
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
  const errorCount = useGrammarStore((state) => state.errors.length);
  const [grammarDrawerMounted, setGrammarDrawerMounted] = useState(false);
  const router = useRouter();
  const t = useTranslations();
  const undoLabel = t("richEditor.undo");
  const redoLabel = t("richEditor.redo");

  useEffect(() => {
    if (errorCount > 0) {
      setGrammarDrawerMounted(true);
    }
  }, [errorCount]);

  useEffect(() => {
    const handleOpenDrawer = () => setGrammarDrawerMounted(true);
    document.addEventListener("open-grammar-drawer", handleOpenDrawer);
    return () => {
      document.removeEventListener("open-grammar-drawer", handleOpenDrawer);
    };
  }, []);

  const syncStatus = useResumeStore((state) => state.syncStatus);
  const retryCloudSync = useResumeStore((state) => state.retryCloudSync);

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
      className="sticky top-0 z-10 h-16 shrink-0 border-b bg-background"
      initial={{ y: -100 }}
      animate={{ y: 0 }}
    >
      <div className="flex items-center justify-between px-6 h-full pr-2">
        <div className="flex items-center space-x-4 scrollbar-hide">
          <motion.div
            className="flex items-center space-x-2 shrink-0 cursor-pointer"
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            onClick={() => {
              router.push("/app/dashboard/resumes");
            }}
          >
            <span className="text-lg font-semibold">{t("common.title")}</span>
          </motion.div>

          <span className="text-muted-foreground/30 hidden md:inline-block font-light">/</span>

          <div className="relative hidden md:flex items-center group">
            <Input
              key={resumeId || "resume-title"}
              defaultValue={resumeTitle || ""}
              onBlur={(e) => {
                updateResumeTitle(e.target.value || "未命名简历");
              }}
              className="w-56 text-sm h-8 bg-muted/30 border-transparent hover:bg-muted/60 focus:bg-background transition-colors px-2.5 py-1 pr-8 shadow-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:border-border rounded-md font-medium text-foreground/90 hover:text-foreground"
              placeholder="简历名称"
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
                      void retryCloudSync();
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
                  {t("previewDock.cloudSync.bannerDescription")}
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
          {grammarDrawerMounted && (
            <React.Suspense fallback={null}>
              <LazyGrammarCheckDrawer />
            </React.Suspense>
          )}
          {errorCount > 0 && (
             <div 
                className="flex items-center space-x-1 cursor-pointer animate-pulse"
                onClick={() => document.dispatchEvent(new CustomEvent('open-grammar-drawer'))}
             >
                  <AlertCircle className="w-4 h-4 text-red-500" />
                  <span className="text-sm text-red-500">
                    {t("grammarCheck.found_issues", { count: errorCount })}
                  </span>
             </div>
          )}

          <div className="md:flex items-center ">
            <PdfExport />
          </div>
        </div>
      </div>
    </motion.header>
  );
}
