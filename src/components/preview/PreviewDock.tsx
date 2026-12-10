import React, { useCallback, useEffect, useState } from "react";
import {
  Edit2,
  PanelRightClose,
  PanelRightOpen,
  Home,
  Copy,
  Download,
  Eye,
  FileText,
  LayoutPanelLeft,
} from "lucide-react";
import { toast } from "sonner";
import { AnimatePresence, motion } from "framer-motion";
import { useTranslations } from "@/i18n/compat/client";
import { useRouter } from "@/lib/navigation";
import { Dock, DockIcon } from "@/components/magicui/dock";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from "@/components/ui/tooltip";
import TemplateSheet from "@/components/shared/TemplateSheet";
import { cn } from "@/lib/utils";
import { flushResumeCloudSave, useResumeStore } from "@/store/useResumeStore";
import { useAIAssistantStore } from "@/store/useAIAssistantStore";
import {
  dismissSidebarGuide,
  shouldShowSidebarGuide,
} from "@/lib/sidebar-guide";
import { FAQDialog } from "./FAQDialog";
import PdfExport from "@/components/shared/PdfExport";

export type IconProps = React.HTMLAttributes<SVGElement>;

interface PreviewDockProps {
  sidePanelCollapsed: boolean;
  editPanelCollapsed: boolean;
  previewPanelCollapsed: boolean;
  toggleSidePanel: () => void;
  toggleEditPanel: () => void;
  togglePreviewPanel: () => void;
  resumeContentRef: React.RefObject<HTMLDivElement>;
}

const MagicThread = ({ height = 40 }: { height?: number }) => (
  <div className="relative flex flex-col items-center" style={{ height }}>
    {/* Base dashed line */}
    <div className="absolute inset-y-0 w-[1px] border-l border-dashed border-primary/30" />
    
    {/* Traveling pulse */}
    <motion.div
      className="absolute top-0 w-[1px] h-4 bg-gradient-to-b from-transparent via-primary to-transparent"
      animate={{
        top: ["0%", "100%"],
        opacity: [0, 1, 0],
      }}
      transition={{
        duration: 2.5,
        repeat: Infinity,
        ease: "easeInOut",
      }}
    />
  </div>
);
const PreviewDock = ({
  sidePanelCollapsed,
  editPanelCollapsed,
  previewPanelCollapsed,
  toggleSidePanel,
  toggleEditPanel,
  togglePreviewPanel,
  resumeContentRef
}: PreviewDockProps) => {
  const router = useRouter();
  const t = useTranslations("previewDock");

  const duplicateResume = useResumeStore((state) => state.duplicateResume);
  const setActiveResume = useResumeStore((state) => state.setActiveResume);
  const activeResumeId = useResumeStore((state) => state.activeResumeId);
  const autoOnePage = useResumeStore((state) =>
    Boolean(state.activeResume?.globalSettings?.autoOnePage)
  );
  const updateGlobalSettings = useResumeStore(
    (state) => state.updateGlobalSettings
  );

  const isAssistantOpen = useAIAssistantStore((state) => state.isOpen);
  const isAnalyzing = useAIAssistantStore((state) => state.isAnalyzing);
  const pendingSuggestionsCount = useAIAssistantStore(
    (state) =>
      state.result?.suggestions.filter((s) => s.status === "pending").length ?? 0
  );
  const toggleAssistant = useAIAssistantStore((state) => state.toggleAssistant);

  const [showSidebarGuide, setShowSidebarGuide] = useState(false);
  const [isCopying, setIsCopying] = useState(false);

  useEffect(() => {
    setShowSidebarGuide(
      shouldShowSidebarGuide(activeResumeId) && sidePanelCollapsed
    );
  }, [activeResumeId, sidePanelCollapsed]);

  useEffect(() => {
    if (!showSidebarGuide) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        dismissSidebarGuide(activeResumeId);
        setShowSidebarGuide(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showSidebarGuide, activeResumeId]);

  const handleDismissSidebarGuide = useCallback(() => {
    dismissSidebarGuide(activeResumeId);
    setShowSidebarGuide(false);
  }, [activeResumeId]);

  const handleToggleAssistant = useCallback(() => {
    toggleAssistant();
  }, [toggleAssistant]);

  const handleCopyResume = useCallback(async () => {
    if (!activeResumeId || isCopying) return;
    const previousResumeId = activeResumeId;
    setIsCopying(true);
    try {
      const newId = duplicateResume(activeResumeId);
      if (!newId) {
        toast.error(t("copyResume.error"));
        return;
      }
      const targetPath = `/app/workbench/${newId}`;
      const saved = await flushResumeCloudSave(newId);
      if (!saved) {
        setActiveResume(previousResumeId);
        toast.error(t("copyResume.error"));
        return;
      }
      setActiveResume(newId);
      toast.success(t("copyResume.success"));
      await router.push({ to: "/app/workbench/$id", params: { id: newId } });

      requestAnimationFrame(() => {
        if (window.location.pathname !== targetPath) {
          window.location.assign(targetPath);
        }
      });
    } catch {
      setActiveResume(previousResumeId);
      toast.error(t("copyResume.error"));
    } finally {
      setIsCopying(false);
    }
  }, [activeResumeId, duplicateResume, isCopying, router, setActiveResume, t]);

  return (
    <>
      <div
        aria-hidden={isAssistantOpen}
        ref={(el) => {
          if (el) el.inert = isAssistantOpen;
        }}
        className={cn(
          "hidden md:flex flex-col items-center fixed top-1/2 right-3 transform -translate-y-1/2 z-[40] transition-all duration-200",
          isAssistantOpen && "opacity-0 pointer-events-none translate-x-3"
        )}
      >
        <TooltipProvider delayDuration={0}>
          <Dock className="bg-background/80 border border-border/40 shadow-xl mb-0">
            <div className="flex flex-col gap-2">
              <DockIcon>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div
                      className={cn(
                        "flex cursor-pointer h-7 w-7 items-center justify-center rounded-lg",
                        "hover:bg-gray-100/50 dark:hover:bg-secondary/50"
                      )}
                    >
                      <TemplateSheet />
                    </div>
                  </TooltipTrigger>
                  <TooltipContent side="left" sideOffset={10}>
                    <p>{t("switchTemplate")}</p>
                  </TooltipContent>
                </Tooltip>
              </DockIcon>
              <DockIcon>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={t("aiAssistant.tooltip")}
                      className={cn(
                        "relative flex cursor-pointer h-[30px] w-[30px] items-center justify-center rounded-sm",
                        "hover:bg-gray-100/50 dark:hover:bg-secondary/50",
                        "transition-all duration-200",
                        isAssistantOpen && [
                          "bg-primary text-primary-foreground",
                          "hover:bg-primary/90 dark:hover:bg-primary/90",
                          "shadow-sm",
                        ],
                        isAnalyzing && "animate-pulse"
                      )}
                      onClick={handleToggleAssistant}
                    >
                      <span
                        className={cn(
                          "text-[11px] font-extrabold tracking-tight leading-none select-none",
                          !isAssistantOpen && "text-foreground"
                        )}
                      >
                        AI
                      </span>
                      {pendingSuggestionsCount > 0 && !isAssistantOpen && (
                        <span className="absolute -top-0.5 -right-0.5 flex h-2.5 w-2.5">
                          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500 ring-1 ring-background" />
                        </span>
                      )}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="left" sideOffset={10}>
                    <p>
                      {isAnalyzing
                        ? t("aiAssistant.analyzing")
                        : t("aiAssistant.tooltip")}
                    </p>
                  </TooltipContent>
                </Tooltip>
              </DockIcon>
              <DockIcon>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={t("autoOnePage.tooltip")}
                      aria-pressed={autoOnePage}
                      className={cn(
                        "flex cursor-pointer h-[30px] w-[30px] items-center justify-center rounded-sm",
                        "hover:bg-gray-100/50 dark:hover:bg-secondary/50",
                        "transition-all duration-200",
                        autoOnePage && [
                          "bg-primary text-primary-foreground",
                          "hover:bg-primary/90 dark:hover:bg-primary/90",
                          "shadow-sm"
                        ]
                      )}
                      onClick={() => {
                        updateGlobalSettings({ autoOnePage: !autoOnePage });
                        toast.success(
                          autoOnePage
                            ? t("autoOnePage.disabled")
                            : t("autoOnePage.enabled")
                        );
                      }}
                    >
                      <FileText className="h-4 w-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="left" sideOffset={10}>
                    <p>{t("autoOnePage.tooltip")}</p>
                  </TooltipContent>
                </Tooltip>
              </DockIcon>
              <DockIcon>
                <Tooltip>
                  <PdfExport>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={t("export.tooltip")}
                        className={cn(
                          "flex cursor-pointer h-7 w-7 items-center justify-center rounded-lg",
                          "hover:bg-gray-100/50 dark:hover:bg-secondary/50",
                          "transition-all duration-200"
                        )}
                      >
                        <Download className="h-4 w-4" />
                      </button>
                    </TooltipTrigger>
                  </PdfExport>
                  <TooltipContent side="left" sideOffset={10}>
                    <p>{t("export.tooltip")}</p>
                  </TooltipContent>
                </Tooltip>
              </DockIcon>
              <DockIcon>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      disabled={isCopying}
                      aria-label={t("copyResume.tooltip")}
                      className={cn(
                        "flex cursor-pointer h-7 w-7 items-center justify-center rounded-lg",
                        "hover:bg-gray-100/50 dark:hover:bg-secondary/50",
                        isCopying && "opacity-50 pointer-events-none"
                      )}
                      onClick={handleCopyResume}
                    >
                      <Copy className="h-4 w-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="left" sideOffset={10}>
                    <p>{t("copyResume.tooltip")}</p>
                  </TooltipContent>
                </Tooltip>
              </DockIcon>
              <div className="w-full h-[1px] bg-border" />
              <div className="relative flex items-center justify-center">
                <AnimatePresence>
                  {showSidebarGuide && !isAssistantOpen && (
                    <div className="absolute right-[calc(100%+16px)] top-1/2 -translate-y-1/2 z-[55]">
                      <motion.div
                        role="dialog"
                        aria-label={t("sidebarGuide.title")}
                        initial={{ opacity: 0, x: 8, scale: 0.96 }}
                        animate={{ opacity: 1, x: 0, scale: 1 }}
                        exit={{ opacity: 0, x: 6, scale: 0.96 }}
                        transition={{ duration: 0.2 }}
                        className="relative w-64 rounded-xl border border-border bg-white dark:bg-zinc-900 text-popover-foreground p-3.5 shadow-xl"
                      >
                        {/* Pointer arrow directed right toward the Sidebar toggle button */}
                        <div
                          aria-hidden="true"
                          className="absolute -right-[7px] top-1/2 -translate-y-1/2 h-3.5 w-3.5 rotate-45 border-r border-t border-border bg-white dark:bg-zinc-900"
                        />
                        <div className="relative space-y-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                            <LayoutPanelLeft className="h-3.5 w-3.5 text-primary shrink-0" />
                            <span>{t("sidebarGuide.title")}</span>
                          </div>
                          <p className="text-xs text-muted-foreground leading-relaxed">
                            {t("sidebarGuide.description")}
                          </p>
                          <div className="flex items-center justify-end pt-0.5">
                            <Button
                              type="button"
                              size="sm"
                              className="h-7 px-3 text-xs font-medium"
                              onClick={handleDismissSidebarGuide}
                            >
                              {t("sidebarGuide.dismiss")}
                            </Button>
                          </div>
                        </div>
                      </motion.div>
                    </div>
                  )}
                </AnimatePresence>
                <DockIcon>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={
                          sidePanelCollapsed
                            ? t("sidePanel.expand")
                            : t("sidePanel.collapse")
                        }
                        onClick={() => {
                          if (showSidebarGuide) handleDismissSidebarGuide();
                          toggleSidePanel();
                        }}
                        className={cn(
                          "flex h-[30px] w-[30px] items-center justify-center rounded-sm transition-all",
                          "hover:bg-gray-100/50 dark:hover:bg-secondary/50",
                          "active:scale-95",
                          !sidePanelCollapsed && [
                            "bg-primary text-primary-foreground",
                            "hover:bg-primary/90 dark:hover:bg-primary/90",
                            "shadow-sm"
                          ],
                          showSidebarGuide &&
                            "ring-2 ring-primary/70 ring-offset-2 ring-offset-background"
                        )}
                      >
                        {sidePanelCollapsed && <PanelRightClose size={20} />}
                        {!sidePanelCollapsed && <PanelRightOpen size={20} />}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent
                      side="left"
                      sideOffset={10}
                      className={cn(showSidebarGuide && "hidden")}
                    >
                      <p>
                        {sidePanelCollapsed
                          ? t("sidePanel.expand")
                          : t("sidePanel.collapse")}
                      </p>
                    </TooltipContent>
                  </Tooltip>
                </DockIcon>
              </div>
              <DockIcon>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={
                        editPanelCollapsed
                          ? t("editPanel.expand")
                          : t("editPanel.collapse")
                      }
                      onClick={toggleEditPanel}
                      className={cn(
                        "flex h-[30px] w-[30px] items-center justify-center rounded-sm transition-all",
                        "hover:bg-gray-100/50 dark:hover:bg-secondary/50",
                        "active:scale-95",
                        !editPanelCollapsed && [
                          "bg-primary text-primary-foreground",
                          "hover:bg-primary/90 dark:hover:bg-primary/90",
                          "shadow-sm"
                        ]
                      )}
                    >
                      <Edit2 size={20} />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="left" sideOffset={10}>
                    {editPanelCollapsed
                      ? t("editPanel.expand")
                      : t("editPanel.collapse")}
                  </TooltipContent>
                </Tooltip>
              </DockIcon>
              <DockIcon>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={
                        previewPanelCollapsed
                          ? t("previewPanel.expand")
                          : t("previewPanel.collapse")
                      }
                      onClick={togglePreviewPanel}
                      className={cn(
                        "flex h-[30px] w-[30px] items-center justify-center rounded-sm transition-all",
                        "hover:bg-gray-100/50 dark:hover:bg-secondary/50",
                        "active:scale-95",
                        !previewPanelCollapsed && [
                          "bg-primary text-primary-foreground",
                          "hover:bg-primary/90 dark:hover:bg-primary/90",
                          "shadow-sm"
                        ]
                      )}
                    >
                      <Eye size={20} />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="left" sideOffset={10}>
                    {previewPanelCollapsed
                      ? t("previewPanel.expand")
                      : t("previewPanel.collapse")}
                  </TooltipContent>
                </Tooltip>
              </DockIcon>
              <div className="w-full h-[1px] bg-border" />
 
              <DockIcon>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={t("backToDashboard")}
                      className={cn(
                        "flex cursor-pointer h-7 w-7 items-center justify-center rounded-lg",
                        "hover:bg-gray-100/50 dark:hover:bg-secondary/50"
                      )}
                      onClick={() => router.push("/app/dashboard/resumes")}
                    >
                      <Home className="h-4 w-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="left" sideOffset={10}>
                    <p>{t("backToDashboard")}</p>
                  </TooltipContent>
                </Tooltip>
              </DockIcon>
            </div>
          </Dock>
        </TooltipProvider>

        <MagicThread height={60} />
        
        <div className="w-[56px] flex justify-center">
          <FAQDialog />
        </div>
      </div>
    </>
  );
};

export default React.memo(PreviewDock);
