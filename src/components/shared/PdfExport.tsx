import React, { useState } from "react";
import { useTranslations, useLocale } from "@/i18n/compat/client";
import { Download, Loader2, ChevronDown, ShieldCheck } from "lucide-react";
import { useResumeStore } from "@/store/useResumeStore";
import { Button } from "@/components/ui/button";
import {
  exportResumeAsJson,
  exportResumeAsMarkdown,
  exportToLongPageImage,
  exportToLongPagePdf,
  exportToPdf
} from "@/utils/export";
import { exportResumeToBrowserPrint } from "@/utils/print";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

import {
  PdfGlassIcon,
  ImageGlassIcon,
  PrintGlassIcon,
  JsonGlassIcon,
  MarkdownGlassIcon,
} from "./GlassIcons";


const ExportCard = ({
  icon: Icon,
  title,
  description,
  onClick,
  isLoading,
  isDisabled,
  bgGradientClass,
  hoverBorderClass,
}: {
  icon: React.ElementType | any,
  title: string,
  description: string,
  onClick: () => void,
  isLoading: boolean,
  isDisabled?: boolean,
  bgGradientClass?: string,
  hoverBorderClass?: string,
}) => {
  const disabled = isLoading || isDisabled;

  return (
    <div
      onClick={() => {
        if (!disabled) onClick();
      }}
      className={cn(
        "group relative flex flex-col justify-center overflow-hidden p-4 pl-[92px] sm:p-6 sm:pl-[136px] min-h-[96px] sm:min-h-[130px] rounded-2xl sm:rounded-3xl border border-border/50 bg-card text-card-foreground shadow-sm transition-all duration-500",
        disabled ? "opacity-70 cursor-not-allowed" : cn("cursor-pointer hover:shadow-2xl active:scale-[0.98] hover:-translate-y-1 hover:bg-muted/10", hoverBorderClass)
      )}
    >
      {/* 顶部内发光高光，增加卡片立体感 */}
      <div className="absolute inset-0 rounded-2xl sm:rounded-3xl ring-1 ring-inset ring-white/10 pointer-events-none mix-blend-overlay opacity-0 group-hover:opacity-100 transition-opacity duration-500" />

      {/* 底部环境光晕，让图标色渗入背景 */}
      <div className={cn(
        "absolute inset-0 pointer-events-none transition-opacity duration-500 bg-gradient-to-r to-transparent",
        disabled ? "opacity-50" : "opacity-0 group-hover:opacity-100",
        bgGradientClass
      )} />

      {/* 调整后的图标层：完全收入卡片内部，尺寸克制 */}
      <div className={cn(
        "absolute left-3.5 sm:left-6 top-1/2 -translate-y-1/2 w-16 h-16 sm:w-24 sm:h-24 transition-transform duration-500 will-change-transform drop-shadow-xl pointer-events-none",
        disabled ? "-rotate-6 scale-[1.05] opacity-80" : "-rotate-6 group-hover:scale-[1.1] group-hover:-rotate-3"
      )}>
        <Icon className="w-full h-full object-contain" isLoading={isLoading} />
      </div>

      {/* 文本内容说明 */}
      <div className="relative z-10 flex flex-col pointer-events-none">
        <h3 className="font-semibold text-[15px] sm:text-[17px] mb-1 sm:mb-1.5 tracking-tight text-foreground/90 transition-colors">{title}</h3>
        <p className="text-xs sm:text-[13px] text-muted-foreground/75 leading-relaxed line-clamp-3 group-hover:text-muted-foreground/90 transition-colors">
          {description}
        </p>
      </div>
    </div>
  );
};

const PdfExport = ({
  children,
  compact = false,
}: {
  children?: React.ReactNode;
  compact?: boolean;
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isExportingLongPage, setIsExportingLongPage] = useState(false);
  const [isExportingImage, setIsExportingImage] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  const [isExportingJson, setIsExportingJson] = useState(false);
  const [isExportingMarkdown, setIsExportingMarkdown] = useState(false);
  const title = useResumeStore((state) => state.activeResume?.title);
  const pagePadding = useResumeStore(
    (state) => state.activeResume?.globalSettings?.pagePadding || 0
  );
  const fontFamily = useResumeStore(
    (state) => state.activeResume?.globalSettings?.fontFamily
  );
  const t = useTranslations("pdfExport");
  const locale = useLocale();
  const tBasicField = useTranslations("workbench.basicPanel.basicFields");

  const handleExport = async () => {
    await exportToPdf({
      elementId: "resume-preview",
      title: title || "resume",
      pagePadding,
      fontFamily,
      onStart: () => setIsExporting(true),
      onEnd: () => setIsExporting(false),
      successMessage: t("toast.success"),
      errorMessage: t("toast.error")
    });
  };

  const handleLongPageExport = async () => {
    await exportToLongPagePdf({
      elementId: "resume-preview",
      title: title || "resume",
      pagePadding,
      fontFamily,
      onStart: () => setIsExportingLongPage(true),
      onEnd: () => setIsExportingLongPage(false),
      successMessage: t("toast.success"),
      errorMessage: t("toast.error")
    });
  };

  const handleLongPageImageExport = async () => {
    await exportToLongPageImage({
      elementId: "resume-preview",
      title: title || "resume",
      pagePadding,
      fontFamily,
      onStart: () => setIsExportingImage(true),
      onEnd: () => setIsExportingImage(false),
      successMessage: t("toast.imageSuccess"),
      errorMessage: t("toast.imageError")
    });
  };

  const handleJsonExport = () => {
    const activeResume = useResumeStore.getState().activeResume;
    exportResumeAsJson({
      resume: activeResume,
      title,
      onStart: () => setIsExportingJson(true),
      onEnd: () => setIsExportingJson(false),
      successMessage: t("toast.jsonSuccess"),
      errorMessage: t("toast.jsonError")
    });
  };

  const handleMarkdownExport = () => {
    const activeResume = useResumeStore.getState().activeResume;
    exportResumeAsMarkdown({
      resume: activeResume,
      title,
      onStart: () => setIsExportingMarkdown(true),
      onEnd: () => setIsExportingMarkdown(false),
      successMessage: t("toast.markdownSuccess"),
      errorMessage: t("toast.markdownError"),
      markdownOptions: {
        locale,
        basicFieldLabels: {
          name: tBasicField("name"),
          title: tBasicField("title"),
          employementStatus: tBasicField("employementStatus"),
          birthDate: tBasicField("birthDate"),
          email: tBasicField("email"),
          phone: tBasicField("phone"),
          location: tBasicField("location")
        }
      }
    });
  };

  const handlePrint = async () => {
    const resumeContent = document.getElementById("resume-preview");
    if (!resumeContent) {
      console.error("Resume content not found");
      return;
    }

    try {
      setIsPrinting(true);
      await exportResumeToBrowserPrint(
        resumeContent,
        pagePadding,
        fontFamily
      );
    } finally {
      setIsPrinting(false);
    }
  };

  const isLoading =
    isExporting ||
    isExportingLongPage ||
    isExportingImage ||
    isExportingJson ||
    isExportingMarkdown ||
    isPrinting;
  const loadingText =
    isExporting || isExportingLongPage || isExportingImage || isPrinting
      ? t("button.exporting")
    : isExportingJson
      ? t("button.exportingJson")
      : isExportingMarkdown
        ? t("button.exportingMarkdown")
        : "";

  return (
    <Dialog open={isOpen} onOpenChange={(val) => {
      if (isLoading) return; // 导出中不允许关闭，以防止打断流程或丢失提示
      setIsOpen(val);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("resume-export-dialog-change", {
            detail: { open: val },
          })
        );
      }
    }}>
      <DialogTrigger asChild>
        {children ? children : (
          <Button
            className={cn(
              "font-medium flex items-center transition-all hover:shadow-sm disabled:opacity-50 disabled:cursor-not-allowed",
              compact
                ? "h-8 px-2.5 rounded-lg text-xs gap-1"
                : "px-4 py-2 rounded-xl text-sm gap-2"
            )}
            disabled={isLoading}
          >
            {isLoading ? (
              <>
                <Loader2 className={cn(compact ? "w-3.5 h-3.5" : "w-4 h-4", "animate-spin")} />
                <span>{loadingText}</span>
              </>
            ) : (
              <>
                <Download className={compact ? "w-3.5 h-3.5" : "w-4 h-4"} />
                <span>{t("button.export")}</span>
                {!compact && <ChevronDown className="w-3.5 h-3.5 opacity-60 ml-0.5" />}
              </>
            )}
          </Button>
        )}
      </DialogTrigger>

      <DialogContent className="w-[95vw] max-w-4xl max-h-[90dvh] flex flex-col gap-0 p-0 rounded-2xl sm:rounded-[2rem] border border-border/60 shadow-[0_20px_60px_-15px_rgba(0,0,0,0.1)] bg-white dark:bg-background overflow-hidden">
        {/* 头部区域：带精美网格和高光 */}
        <div className="relative shrink-0 p-4 sm:p-8 sm:pb-6 border-b border-border/40 bg-muted/10">
          {/* SaaS 网格底纹背景 */}
          <div className="absolute inset-0 bg-[linear-gradient(to_right,#80808012_1px,transparent_1px),linear-gradient(to_bottom,#80808012_1px,transparent_1px)] bg-[size:24px_24px] pointer-events-none [mask-image:radial-gradient(ellipse_60%_50%_at_50%_0%,#000_70%,transparent_100%)]" />

          <DialogHeader className="relative gap-1.5 sm:gap-2 text-left pr-6">
            <DialogTitle className="text-lg sm:text-2xl font-bold tracking-tight">
              {t("modal.title")}
            </DialogTitle>
            <DialogDescription className="text-xs sm:text-[15px] text-muted-foreground/80 mt-0.5 sm:mt-1">
              {t("modal.subtitle")}
            </DialogDescription>
          </DialogHeader>
        </div>

        {/* 卡片展示区域 */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-8 bg-white dark:bg-background">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 sm:gap-5 relative">
            <ExportCard
              icon={PdfGlassIcon}
              title={t("button.exportPdf")}
              description={t("modal.pdfDesc")}
              isLoading={isExporting}
              isDisabled={isLoading}
              onClick={handleExport}
              bgGradientClass="from-rose-500/10 dark:from-rose-500/20"
              hoverBorderClass="hover:border-rose-500/40 hover:ring-1 hover:ring-rose-500/20"
            />
            <ExportCard
              icon={PdfGlassIcon}
              title={t("button.exportLongPagePdf")}
              description={t("modal.longPagePdfDesc")}
              isLoading={isExportingLongPage}
              isDisabled={isLoading}
              onClick={handleLongPageExport}
              bgGradientClass="from-violet-500/10 dark:from-violet-500/20"
              hoverBorderClass="hover:border-violet-500/40 hover:ring-1 hover:ring-violet-500/20"
            />
            <ExportCard
              icon={ImageGlassIcon}
              title={t("button.exportLongPageImage")}
              description={t("modal.longPageImageDesc")}
              isLoading={isExportingImage}
              isDisabled={isLoading}
              onClick={handleLongPageImageExport}
              bgGradientClass="from-teal-500/10 dark:from-teal-500/20"
              hoverBorderClass="hover:border-teal-500/40 hover:ring-1 hover:ring-teal-500/20"
            />
            <ExportCard
              icon={PrintGlassIcon}
              title={t("button.print")}
              description={t("modal.printDesc")}
              isLoading={isPrinting}
              isDisabled={isLoading}
              onClick={handlePrint}
              bgGradientClass="from-sky-500/10 dark:from-sky-500/20"
              hoverBorderClass="hover:border-sky-500/40 hover:ring-1 hover:ring-sky-500/20"
            />
            <ExportCard
              icon={JsonGlassIcon}
              title={t("button.exportJson")}
              description={t("modal.jsonDesc")}
              isLoading={isExportingJson}
              isDisabled={isLoading}
              onClick={handleJsonExport}
              bgGradientClass="from-amber-500/10 dark:from-amber-500/20"
              hoverBorderClass="hover:border-amber-500/40 hover:ring-1 hover:ring-amber-500/20"
            />
            <ExportCard
              icon={MarkdownGlassIcon}
              title={t("button.exportMarkdown")}
              description={t("modal.markdownDesc")}
              isLoading={isExportingMarkdown}
              isDisabled={isLoading}
              onClick={handleMarkdownExport}
              bgGradientClass="from-indigo-500/10 dark:from-indigo-500/20"
              hoverBorderClass="hover:border-indigo-500/40 hover:ring-1 hover:ring-indigo-500/20"
            />
          </div>

          {/* 隐私保护横幅 */}
          <div className="mt-6 flex items-center gap-2 p-3 sm:px-4 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-100 dark:border-emerald-500/20 text-emerald-600 dark:text-emerald-400">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <p className="text-[13px] font-medium">
              {t("modal.privacyNotice")}
            </p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default PdfExport;
