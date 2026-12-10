
import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { DEFAULT_TEMPLATES } from "@/config";
import { cn } from "@/lib/utils";
import { useResumeStore } from "@/store/useResumeStore";
import { useAutoOnePage } from "@/hooks/useAutoOnePage";
import { useTranslations } from "@/i18n/compat/client";
import { normalizeFontFamily } from "@/utils/fonts";
import { getPageContentHeight, RESUME_LAYOUT_CSS } from "@/utils/resumeLayout";
import ResumeTemplateComponent from "../templates";

interface PreviewPanelProps {
  isMobile?: boolean;
  sidePanelCollapsed: boolean;
  editPanelCollapsed: boolean;
  previewPanelCollapsed: boolean;
  toggleSidePanel: () => void;
  toggleEditPanel: () => void;
  togglePreviewPanel: () => void;
}

const A4_WIDTH_PX = 793.700787;
const A4_MIN_HEIGHT_PX = 1122.519685;

const PageBreakLine = React.memo(
  ({
    pageNumber,
    contentPerPagePx,
    pagePadding,
  }: {
    pageNumber: number;
    contentPerPagePx: number;
    pagePadding: number;
  }) => {
    // 预览中 #resume-preview 有 padding-top，内容从 pagePadding 位置开始
    // 每页能容纳 contentPerPagePx 高度的内容（与 Puppeteer PDF margin 一致）
    // 第 N 页结束位置 = pagePadding + N * contentPerPagePx
    const top = pagePadding + pageNumber * contentPerPagePx;

    return (
      <div
        className="absolute left-0 right-0 pointer-events-none page-break-line"
        style={{ top: `${top}px` }}
      >
        <div className="relative w-full">
          <div className="absolute w-full border-t-2 border-dashed border-red-400" />
          <div className="absolute right-0 -top-6 text-xs text-red-500">
            第{pageNumber}页结束
          </div>
        </div>
      </div>
    );
  }
);

PageBreakLine.displayName = "PageBreakLine";

const PreviewPanel = React.forwardRef<HTMLDivElement, PreviewPanelProps>(
  (
    {
      isMobile = false,
      sidePanelCollapsed,
      editPanelCollapsed,
      previewPanelCollapsed,
      toggleSidePanel,
      toggleEditPanel,
      togglePreviewPanel,
    },
    ref
  ) => {
    const activeResume = useResumeStore((state) => state.activeResume);
    const setActiveSection = useResumeStore((state) => state.setActiveSection);
    const selectedFontFamily = normalizeFontFamily(
      activeResume?.globalSettings?.fontFamily
    );
    const t = useTranslations("previewDock");
    const template = useMemo(() => {
      return (
        DEFAULT_TEMPLATES.find((t) => t.id === activeResume?.templateId) ||
        DEFAULT_TEMPLATES[0]
      );
    }, [activeResume?.templateId]);

    const startRef = useRef<HTMLDivElement>(null);
    const previewRef = useRef<HTMLDivElement>(null);
    const internalResumeContentRef = useRef<HTMLDivElement>(null);
    const resumeContentRef = (ref as React.MutableRefObject<HTMLDivElement>) || internalResumeContentRef;
    const [mobileScale, setMobileScale] = useState(0.45);
    const [measuredPageHeight, setMeasuredPageHeight] = useState(A4_MIN_HEIGHT_PX);
    const pagePadding = activeResume?.globalSettings?.pagePadding || 0;
    const autoOnePageEnabled = activeResume?.globalSettings?.autoOnePage || false;

    useEffect(() => {
      if (!isMobile) return;
      const container = previewRef.current;
      if (!container) return;

      const updateScale = (width: number) => {
        if (width <= 0) return;
        const availWidth = Math.max(240, width - 24);
        setMobileScale(Math.min(1, availWidth / A4_WIDTH_PX));
      };

      updateScale(container.clientWidth);
      const observer = new ResizeObserver((entries) => {
        updateScale(entries[0]?.contentRect.width ?? container.clientWidth);
      });
      observer.observe(container);
      return () => observer.disconnect();
    }, [isMobile, activeResume?.id]);

    useEffect(() => {
      if (!isMobile) return;
      const sheet = startRef.current;
      if (!sheet) return;

      const updateHeight = () => {
        const nextHeight = Math.max(A4_MIN_HEIGHT_PX, sheet.offsetHeight || 0);
        setMeasuredPageHeight(nextHeight);
      };

      updateHeight();
      const observer = new ResizeObserver(updateHeight);
      observer.observe(sheet);
      return () => observer.disconnect();
    }, [isMobile, activeResume?.id, activeResume?.templateId]);

    const { contentHeight, scaleFactor, pageCount, cannotFit } = useAutoOnePage({
      contentRef: resumeContentRef,
      resumeId: activeResume?.id,
      pagePadding,
      enabled: autoOnePageEnabled,
    });

    const contentPerPagePx = getPageContentHeight(pagePadding);
    const pageBreakCount = pageCount - 1;
    const cannotFitMessage = t("autoOnePage.cannotFit");
    const cannotFitToastId = `auto-one-page-cannot-fit-${activeResume?.id}`;

    useEffect(() => {
      if (!autoOnePageEnabled || !cannotFit) return;

      toast.warning(cannotFitMessage, {
        id: cannotFitToastId,
        duration: 5000,
      });

      return () => {
        toast.dismiss(cannotFitToastId);
      };
    }, [autoOnePageEnabled, cannotFit, cannotFitMessage, cannotFitToastId]);

    if (!activeResume) return null;

    const handlePreviewClickCapture = (
      event: React.MouseEvent<HTMLDivElement>
    ) => {
      const target = event.target as HTMLElement | null;
      const sectionElement = target?.closest<HTMLElement>(
        "[data-resume-section-id]"
      );
      const sectionId = sectionElement?.dataset.resumeSectionId;

      if (!sectionId || sectionId === activeResume.activeSection) {
        return;
      }

      setActiveSection(sectionId);
    };

    const resumeSheet = (
      <div
        ref={startRef}
        className={cn(
          "w-[210mm] min-w-[210mm] min-h-[297mm]",
          "bg-white",
          "shadow-lg",
          "relative mx-auto self-start"
        )}
      >
        <div
          ref={resumeContentRef}
          id="resume-preview"
          data-resume-document
          data-auto-one-page={autoOnePageEnabled}
          data-page-count={pageCount}
          onClickCapture={handlePreviewClickCapture}
          style={{
            fontFamily: selectedFontFamily,
            padding: `${pagePadding}px`,
            width: "100%",
          }}
          className="relative"
        >
          <style jsx global>{`
          .grammar-error {
            cursor: help;
            border-bottom: 2px dashed;
            transition: background-color 0.2s ease;
          }

          .grammar-error.spelling {
            border-color: #ef4444;
          }

          .grammar-error.grammar {
            border-color: #f59e0b;
          }

          .grammar-error:hover {
            background-color: rgba(239, 68, 68, 0.1);
          }

          /* 使用属性选择器匹配所有active-*类 */
          .grammar-error[class*="active-"] {
            animation: highlight 2s ease-in-out;
          }

          @keyframes highlight {
            0% {
              background-color: transparent;
            }
            20% {
              background-color: rgba(239, 68, 68, 0.2);
            }
            80% {
              background-color: rgba(239, 68, 68, 0.2);
            }
            100% {
              background-color: transparent;
            }
          }
        `}</style>
          <style>{RESUME_LAYOUT_CSS}</style>
          <div data-resume-content style={{ width: "100%", display: "flow-root", zoom: scaleFactor }}>
            <ResumeTemplateComponent data={activeResume} template={template} />
          </div>
          {contentHeight > 0 && (
            <>
              <div>
                {Array.from(
                  { length: Math.min(pageBreakCount, 20) },
                  (_, i) => {
                    const pageNumber = i + 1;

                    const pageLinePosition =
                      pagePadding + pageNumber * contentPerPagePx;

                    if (pageLinePosition <= contentHeight) {
                      return (
                        <PageBreakLine
                          key={`page-break-${pageNumber}`}
                          pageNumber={pageNumber}
                          contentPerPagePx={contentPerPagePx}
                          pagePadding={pagePadding}
                        />
                      );
                    }
                    return null;
                  }
                ).filter(Boolean)}
              </div>
            </>
          )}
        </div>
      </div>
    );

    return (
      <div
        ref={previewRef}
        className={cn(
          "relative w-full bg-gray-100 dark:bg-background",
          isMobile ? "min-h-full overflow-x-hidden" : "h-full"
        )}
        style={{
          fontFamily: selectedFontFamily,
        }}
      >
        {isMobile ? (
          <div className="flex w-full justify-center px-3 py-3">
            <div
              className="relative shrink-0"
              style={{
                width: `${Math.round(A4_WIDTH_PX * mobileScale)}px`,
                height: `${Math.round(measuredPageHeight * mobileScale)}px`,
              }}
            >
              <div
                style={{
                  width: "210mm",
                  transform: `scale(${mobileScale})`,
                  transformOrigin: "top left",
                }}
              >
                {resumeSheet}
              </div>
            </div>
          </div>
        ) : (
          <div className="py-4 ml-4 px-4 min-h-screen flex justify-center scale-[58%] origin-top md:scale-90 md:origin-top-left">
            {resumeSheet}
          </div>
        )}
      </div>
    );
  });

PreviewPanel.displayName = "PreviewPanel";

export default React.memo(PreviewPanel);
