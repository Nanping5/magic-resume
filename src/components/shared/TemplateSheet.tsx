import { useState } from "react";
import { ImageIcon, Layout, PanelsLeftBottom } from "lucide-react";
import { motion } from "framer-motion";
import { useTranslations, useLocale } from "@/i18n/compat/client";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet-no-overlay";
import { cn } from "@/lib/utils";
import { DEFAULT_TEMPLATES } from "@/config";
import { useResumeStore } from "@/store/useResumeStore";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useTemplateSnapshots } from "@/hooks/useTemplateSnapshots";
import { preloadTemplateComponent } from "@/components/templates/loader";

type TemplateItem = (typeof DEFAULT_TEMPLATES)[number];

interface TemplatePreviewProps {
  template: TemplateItem;
  templateName: string;
  isActive: boolean;
  snapshotSrc: string | null;
  onSelect: (templateId: string) => void;
}

const TemplatePreview = ({
  template,
  templateName,
  isActive,
  snapshotSrc,
  onSelect,
}: TemplatePreviewProps) => {
  return (
    <button
      type="button"
      aria-label={templateName}
      onPointerEnter={() => void preloadTemplateComponent(template.layout)}
      onFocus={() => void preloadTemplateComponent(template.layout)}
      onClick={() => onSelect(template.id)}
      className={cn(
        "relative group rounded-lg overflow-hidden border-2 transition-all duration-200 hover:scale-[1.02] text-left",
        isActive
          ? "border-primary dark:border-primary shadow-lg dark:shadow-black/30"
          : "border-gray-100 hover:border-gray-200 dark:border-border dark:hover:border-input"
      )}
    >
      <div className="relative aspect-[210/297] w-full overflow-hidden bg-gray-50 dark:bg-card">
        {snapshotSrc ? (
          <img
            src={snapshotSrc}
            alt={templateName}
            className="h-full w-full object-cover object-top"
            loading="lazy"
            decoding="async"
            draggable={false}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-gray-50 to-gray-100 text-gray-500 dark:from-card dark:to-background dark:text-muted-foreground">
            <ImageIcon className="h-8 w-8" />
            <span className="px-4 text-center text-sm font-medium">
              {templateName}
            </span>
          </div>
        )}
      </div>
      {isActive && (
        <motion.div
          layoutId="template-selected"
          className="absolute inset-0 z-20 flex items-center justify-center bg-black/10 dark:bg-black/40 pointer-events-none"
        >
          <Layout className="h-8 w-8 text-primary shadow-sm" />
        </motion.div>
      )}
    </button>
  );
};

const TemplateSheet = ({ children }: { children?: React.ReactNode }) => {
  const t = useTranslations("templates");
  const tDashboardTemplates = useTranslations("dashboard.templates");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const templateId = useResumeStore((state) => state.activeResume?.templateId);
  const setTemplate = useResumeStore((state) => state.setTemplate);
  const { snapshotMap } = useTemplateSnapshots(locale);

  const getTemplateName = (template: TemplateItem) => {
    const key = template.id === "left-right" ? "leftRight" : template.id;
    return tDashboardTemplates(`${key}.name`) || template.name;
  };

  const currentTemplate =
    DEFAULT_TEMPLATES.find((template) => template.id === templateId) ||
    DEFAULT_TEMPLATES[0];

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        {children ?? <PanelsLeftBottom size={20} />}
      </SheetTrigger>
      <SheetContent
        side="left"
        className="w-[92vw] max-w-[92vw] sm:w-[75vw] sm:max-w-[75vw] md:w-1/2 md:max-w-1/2 p-4 sm:p-6"
      >
        <SheetHeader>
          <SheetTitle>{t("switchTemplate")}</SheetTitle>
        </SheetHeader>
        <SheetDescription />

        <div className="mt-4 h-[calc(100dvh-7.5rem)]">
          <ScrollArea className="h-full w-full pr-2 sm:pr-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4 pb-8">
              {DEFAULT_TEMPLATES.map((template) => (
                <TemplatePreview
                  key={template.id}
                  template={template}
                  templateName={getTemplateName(template)}
                  isActive={template.id === currentTemplate.id}
                  snapshotSrc={snapshotMap[template.id]}
                  onSelect={setTemplate}
                />
              ))}
            </div>
          </ScrollArea>
        </div>
      </SheetContent>
    </Sheet>
  );
};

export default TemplateSheet;
