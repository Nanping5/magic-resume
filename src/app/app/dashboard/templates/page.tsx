import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { motion } from "framer-motion";
import { useRouter } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { DEFAULT_TEMPLATES } from "@/config";
import { useResumeStore } from "@/store/useResumeStore";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import ResumeTemplateComponent from "@/components/templates";
import { initialResumeState, initialResumeStateEn } from "@/config/initialResumeData";
import type { ResumeTemplate } from "@/types/template";

const A4_WIDTH_PX = 793.700787;
const A4_ASPECT_RATIO = 297 / 210;
const PREVIEW_FONT_FAMILY = "system-ui, sans-serif";

const ResponsiveTemplatePreview = ({
  template,
  baseData,
  selectedColor,
}: {
  template: ResumeTemplate;
  baseData: TemplatePreviewBaseData;
  selectedColor: string;
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const [boxWidth, setBoxWidth] = useState(420);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const updateWidth = (w: number) => {
      if (w > 0) setBoxWidth(Math.min(420, Math.floor(w)));
    };
    updateWidth(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      updateWidth(entries[0]?.contentRect.width ?? 420);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const boxHeight = Math.round(boxWidth * A4_ASPECT_RATIO);
  const scale = boxWidth / A4_WIDTH_PX;

  return (
    <div ref={hostRef} className="w-full flex justify-center pointer-events-none">
      <div
        className="relative bg-white shadow-md ring-1 ring-gray-200/50 overflow-hidden shrink-0"
        style={{ width: `${boxWidth}px`, height: `${boxHeight}px` }}
      >
        <div
          className="resume-preview absolute top-0 left-0 bg-white"
          style={{
            width: "210mm",
            height: "297mm",
            transform: `scale(${scale})`,
            transformOrigin: "top left",
            padding: `${template.spacing.contentPadding}px`,
            fontFamily: PREVIEW_FONT_FAMILY,
          }}
        >
          <ResumeTemplateComponent
            data={buildTemplatePreviewData(
              baseData,
              template,
              selectedColor,
              "preview-mock-id-large"
            )}
            template={template}
          />
        </div>
      </div>
    </div>
  );
};

const PRESET_COLORS = [
  { name: "default", value: "" },
  { name: "blue", value: "#3b82f6" },
  { name: "green", value: "#10b981" },
  { name: "purple", value: "#8b5cf6" },
  { name: "orange", value: "#f97316" },
  { name: "red", value: "#ef4444" },
  { name: "slate", value: "#475569" },
  { name: "black", value: "#000000" },
];

const getTemplateKey = (templateId: string) =>
  templateId === "left-right" ? "leftRight" : templateId;

type TemplatePreviewBaseData =
  | typeof initialResumeState
  | typeof initialResumeStateEn;

const buildTemplatePreviewData = (
  baseData: TemplatePreviewBaseData,
  template: ResumeTemplate,
  selectedColor: string,
  mockId: string
) =>
({
  ...baseData,
  id: mockId,
  templateId: template.id,
  globalSettings: {
    ...baseData.globalSettings,
    themeColor: selectedColor || template.colorScheme.primary,
    sectionSpacing: template.spacing.sectionGap,
    paragraphSpacing: template.spacing.itemGap,
    pagePadding: template.spacing.contentPadding,
  },
  basic: {
    ...baseData.basic,
    layout: template.basic.layout,
  },
} as any);

interface TemplateCardItemProps {
  index: number;
  template: ResumeTemplate;
  templateName: string;
  templateDescription: string;
  baseData: TemplatePreviewBaseData;
  selectedColor: string;
  onPreview: () => void;
  onUseTemplate: () => void;
  previewLabel: string;
  useTemplateLabel: string;
}

const TemplateCardItem = ({
  index,
  template,
  templateName,
  templateDescription,
  baseData,
  selectedColor,
  onPreview,
  onUseTemplate,
  previewLabel,
  useTemplateLabel,
}: TemplateCardItemProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.24);

  useEffect(() => {
    if (!containerRef.current) return;

    const observer = new ResizeObserver((entries) => {
      const { width } = entries[0].contentRect;
      if (width > 0) {
        setScale(width / A4_WIDTH_PX);
      }
    });

    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  const previewData = buildTemplatePreviewData(
    baseData,
    template,
    selectedColor,
    `template-preview-${template.id}`
  );

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: index * 0.08 }}
      whileHover={{ scale: 1.02 }}
      whileTap={{ scale: 0.98 }}
    >
      <Card
        className={cn(
          "group border transition-all duration-200 aspect-[210/297] flex flex-col overflow-hidden",
          "hover:border-primary/40 hover:shadow-lg",
          "dark:hover:border-primary/40"
        )}
      >
        <CardContent
          className="p-0 flex-1 relative bg-gray-50 dark:bg-card overflow-hidden cursor-pointer"
          onClick={onPreview}
        >
          <div
            className="absolute inset-0 pb-6 flex items-center justify-center pointer-events-none transition-transform duration-300 group-hover:scale-[1.02] overflow-hidden"
            ref={containerRef}
          >
            <div className="w-full h-full relative origin-top bg-white">
              <div
                className="resume-preview absolute top-0 left-0 bg-white"
                style={{
                  width: "210mm",
                  height: "297mm",
                  transform: `scale(${scale})`,
                  transformOrigin: "top left",
                  padding: `${template.spacing.contentPadding}px`,
                  fontFamily: PREVIEW_FONT_FAMILY,
                }}
              >
                <ResumeTemplateComponent data={previewData} template={template} />
              </div>
            </div>
          </div>

          <div className="absolute inset-x-0 bottom-0 top-[60%] pointer-events-none bg-gradient-to-t from-white via-white/90 to-transparent dark:from-background dark:via-background/90 z-0" />
          <div className="absolute inset-x-0 bottom-0 pt-12 pb-3 px-4 flex items-end border-t border-transparent z-10 transition-colors group-hover:bg-white/50 dark:group-hover:bg-background/50">
            <div className="flex flex-col w-full">
              <span className="text-[15px] font-semibold truncate text-gray-900 dark:text-foreground drop-shadow-sm">
                {templateName}
              </span>
              <span className="text-[11px] text-gray-600 dark:text-foreground/85 mt-0.5 font-medium truncate">
                {templateDescription}
              </span>
            </div>
          </div>
        </CardContent>

        <CardFooter className="pt-2 pb-2 px-2 bg-white dark:bg-background border-t border-gray-100 dark:border-border z-10">
          <div className="grid grid-cols-2 gap-2 w-full">
            <motion.div
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              transition={{ type: "spring", stiffness: 400, damping: 17 }}
            >
              <Button
                variant="outline"
                className="w-full text-sm hover:bg-gray-100 dark:border-primary/50 dark:hover:bg-primary/10"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  onPreview();
                }}
              >
                {previewLabel}
              </Button>
            </motion.div>

            <motion.div
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              transition={{ type: "spring", stiffness: 400, damping: 17 }}
            >
              <Button
                className="w-full text-sm"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  onUseTemplate();
                }}
              >
                {useTemplateLabel}
              </Button>
            </motion.div>
          </div>
        </CardFooter>
      </Card>
    </motion.div>
  );
};

const TemplatesPage = () => {
  const t = useTranslations("dashboard.templates");
  const locale = useLocale();
  const router = useRouter();
  const createResume = useResumeStore((state) => state.createResume);
  const [previewTemplate, setPreviewTemplate] = useState<string | null>(null);
  const [selectedColor, setSelectedColor] = useState<string>(PRESET_COLORS[0].value);
  const autoPlayRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    let currentIndex = 0;
    autoPlayRef.current = setInterval(() => {
      currentIndex = (currentIndex + 1) % PRESET_COLORS.length;
      setSelectedColor(PRESET_COLORS[currentIndex].value);
    }, 3000);

    return () => {
      if (autoPlayRef.current) {
        clearInterval(autoPlayRef.current);
        autoPlayRef.current = null;
      }
    };
  }, []);

  const handleColorSelect = (value: string) => {
    setSelectedColor(value);
    if (autoPlayRef.current) {
      clearInterval(autoPlayRef.current);
      autoPlayRef.current = null;
    }
  };

  const baseData = locale === "en" ? initialResumeStateEn : initialResumeState;
  const activePreviewTemplate =
    DEFAULT_TEMPLATES.find((template) => template.id === previewTemplate) ??
    null;

  const handleCreateResume = (templateId: string) => {
    const template = DEFAULT_TEMPLATES.find((entry) => entry.id === templateId);
    if (!template) return;

    const resumeId = createResume(templateId);
    const { resumes, updateResume } = useResumeStore.getState();
    const resume = resumes[resumeId];

    if (resume) {
      updateResume(resumeId, {
        globalSettings: {
          ...resume.globalSettings,
          themeColor: selectedColor || template.colorScheme.primary,
          sectionSpacing: template.spacing.sectionGap,
          paragraphSpacing: template.spacing.itemGap,
          pagePadding: template.spacing.contentPadding,
        },
        basic: {
          ...resume.basic,
          layout: template.basic.layout,
        },
      });
    }

    router.push({ to: "/app/workbench/$id", params: { id: resumeId } });
  };

  return (
    <div className="w-full pb-[env(safe-area-inset-bottom)]">
      <div className="w-full max-w-[1600px] mx-auto py-5 sm:py-8 px-4 sm:px-6">
        <div className="flex flex-col space-y-6 sm:space-y-8">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight">{t("title")}</h2>

            <div className="flex max-w-full items-center space-x-2 bg-gray-50/50 dark:bg-card/50 p-2 rounded-full border border-gray-100 dark:border-border backdrop-blur-sm self-start sm:self-auto overflow-x-auto">
              {PRESET_COLORS.map((color) => (
                <button
                  key={color.name}
                  type="button"
                  onClick={() => handleColorSelect(color.value)}
                  className={cn(
                    "relative w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-transform hover:scale-110",
                    selectedColor === color.value
                      ? "ring-2 ring-primary ring-offset-2 dark:ring-offset-background scale-110"
                      : ""
                  )}
                  title={color.name === "default" ? "Default" : color.name}
                >
                  {color.value ? (
                    <div
                      className="w-full h-full rounded-full border border-black/10 dark:border-white/10 shadow-sm"
                      style={{ backgroundColor: color.value }}
                    />
                  ) : (
                    <div className="w-full h-full rounded-full bg-gradient-to-br from-gray-100 to-gray-200 dark:from-secondary dark:to-card border border-gray-300 dark:border-input shadow-sm flex items-center justify-center">
                      <span className="text-[10px] text-gray-500 dark:text-muted-foreground font-medium tracking-tighter">
                        Tpl
                      </span>
                    </div>
                  )}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 min-[480px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4 sm:gap-6">
            {DEFAULT_TEMPLATES.map((template, index) => {
              const templateKey = getTemplateKey(template.id);
              return (
                <TemplateCardItem
                  key={template.id}
                  index={index}
                  template={template}
                  templateName={t(`${templateKey}.name`)}
                  templateDescription={t(`${templateKey}.description`)}
                  baseData={baseData}
                  selectedColor={selectedColor}
                  onPreview={() => setPreviewTemplate(template.id)}
                  onUseTemplate={() => handleCreateResume(template.id)}
                  previewLabel={t("preview")}
                  useTemplateLabel={t("useTemplate")}
                />
              );
            })}
          </div>

          <Dialog
            open={!!previewTemplate}
            onOpenChange={(open) => {
              if (!open) setPreviewTemplate(null);
            }}
          >
            {activePreviewTemplate && (
              <DialogContent className="w-[94vw] max-w-[680px] max-h-[92dvh] p-0 overflow-hidden border-0 shadow-lg rounded-2xl bg-white dark:bg-card flex flex-col gap-0">
                <div className="border-b border-gray-100 dark:border-border px-4 py-3.5 sm:py-4 shrink-0">
                  <DialogTitle className="text-base sm:text-lg font-medium pr-8">
                    {t(`${getTemplateKey(activePreviewTemplate.id)}.name`)}
                  </DialogTitle>
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto bg-gray-50 dark:bg-background p-4 sm:py-8">
                  <ResponsiveTemplatePreview
                    template={activePreviewTemplate}
                    baseData={baseData}
                    selectedColor={selectedColor}
                  />
                </div>
                <div className="p-3 sm:p-4 border-t border-gray-100 dark:border-border flex justify-center shrink-0">
                  <Button
                    className="w-full h-10 sm:h-11"
                    onClick={() => {
                      const templateId = activePreviewTemplate.id;
                      setPreviewTemplate(null);
                      handleCreateResume(templateId);
                    }}
                  >
                    {t("useTemplate")}
                  </Button>
                </div>
              </DialogContent>
            )}
          </Dialog>
        </div>
      </div>
    </div>
  );
};

export const runtime = "edge";

export default TemplatesPage;
