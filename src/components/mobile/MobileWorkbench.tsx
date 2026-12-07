import SectionIcon from "@/components/shared/SectionIcon";

import { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { FileText, Palette, Eye, Loader2, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { useResumeStore } from "@/store/useResumeStore";
import { useAIAssistantStore } from "@/store/useAIAssistantStore";
import { useTranslations } from "@/i18n/compat/client";
import { EditPanel } from "@/components/editor/EditPanel";
import { SidePanel } from "@/components/editor/SidePanel";
import PreviewPanel from "@/components/preview";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";

type TabType = "content" | "style" | "preview";

export function MobileWorkbench() {
  const t = useTranslations("aiAssistant");
  const [activeTab, setActiveTab] = useState<TabType>("content");
  const [exportPreviewNeeded, setExportPreviewNeeded] = useState(false);
  const activeSection = useResumeStore(
    (state) => state.activeResume?.activeSection
  );
  const menuSections = useResumeStore(
    (state) => state.activeResume?.menuSections
  );
  const setActiveSection = useResumeStore((state) => state.setActiveSection);
  const isAssistantOpen = useAIAssistantStore((state) => state.isOpen);
  const isAnalyzing = useAIAssistantStore((state) => state.isAnalyzing);
  const pendingSuggestionsCount = useAIAssistantStore(
    (state) =>
      state.result?.suggestions.filter((s) => s.status === "pending").length ?? 0
  );
  const toggleAssistant = useAIAssistantStore((state) => state.toggleAssistant);

  useEffect(() => {
    const handleExportDialogChange = (event: Event) => {
      const customEvent = event as CustomEvent<{ open?: boolean }>;
      setExportPreviewNeeded(Boolean(customEvent.detail?.open));
    };
    window.addEventListener(
      "resume-export-dialog-change",
      handleExportDialogChange
    );
    return () => {
      window.removeEventListener(
        "resume-export-dialog-change",
        handleExportDialogChange
      );
    };
  }, []);

  // 渲染底部导航项
  const renderNavItem = (tab: TabType, icon: React.ReactNode, label: string) => (
    <button
      onClick={() => setActiveTab(tab)}
      className={cn(
        "relative flex flex-1 flex-col items-center justify-center px-4 py-2 transition-colors",
        activeTab === tab
          ? "text-primary"
          : "text-muted-foreground hover:text-primary/80"
      )}
    >
      <div className={cn("mb-1", activeTab === tab && "scale-110 duration-200")}>
        {icon}
      </div>
      <span className="text-[10px] font-medium">{label}</span>
      {activeTab === tab && (
        <motion.div
          layoutId="mobile-nav-indicator"
          className="absolute top-0 h-1 w-12 rounded-b-full bg-primary"
        />
      )}
    </button>
  );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      {/* 主要内容区域 */}
      <div className="flex-1 overflow-hidden relative">
        <AnimatePresence mode="wait">
          {activeTab === "content" && (
            <motion.div
              key="content"
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 20 }}
              transition={{ duration: 0.2 }}
              className="h-full flex flex-col"
            >
              {/* 顶部模块选择器 */}
              <div className="border-b bg-background/95 backdrop-blur z-10">
                <ScrollArea className="w-full whitespace-nowrap">
                  <div className="flex p-2 space-x-2">
                    {/* 基础信息 */}
                    <button
                      onClick={() => setActiveSection("basic")}
                      className={cn(
                        "inline-flex items-center px-3 py-1.5 rounded-full text-sm font-medium transition-colors border",
                        activeSection === "basic"
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-background text-muted-foreground border-border hover:bg-muted"
                      )}
                    >
                      <SectionIcon icon="basic" sectionId="basic" className="mr-1.5 h-3.5 w-3.5" />
                      基本信息
                    </button>
                    
                    {/* 其他模块 */}
                    {menuSections
                      ?.filter((s) => s.id !== "basic" && s.enabled)
                      .map((section) => (
                        <button
                          key={section.id}
                          onClick={() => setActiveSection(section.id)}
                          className={cn(
                            "inline-flex items-center px-3 py-1.5 rounded-full text-sm font-medium transition-colors border",
                            activeSection === section.id
                              ? "bg-primary text-primary-foreground border-primary"
                              : "bg-background text-muted-foreground border-border hover:bg-muted"
                          )}
                        >
                          <SectionIcon icon={section.icon} sectionId={section.id} className="mr-1.5 h-3.5 w-3.5" />
                          {section.title}
                        </button>
                      ))}
                  </div>
                  <ScrollBar orientation="horizontal" className="invisible" />
                </ScrollArea>
              </div>
              
              {/* 编辑区域 */}
              <div className="flex-1 overflow-hidden">
                <EditPanel />
              </div>
            </motion.div>
          )}

          {activeTab === "style" && (
            <motion.div
              key="style"
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 20 }}
              transition={{ duration: 0.2 }}
              className="h-full overflow-hidden"
            >
              <SidePanel onSectionCreated={() => setActiveTab("content")} />
            </motion.div>
          )}

          {activeTab === "preview" && (
            <motion.div
              key="preview"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 1.05 }}
              transition={{ duration: 0.2 }}
              className="h-full overflow-y-auto bg-gray-100 dark:bg-background"
              data-preview-scroll-container="true"
            >
              <PreviewPanel
                sidePanelCollapsed={true}
                editPanelCollapsed={true}
                previewPanelCollapsed={false}
                toggleSidePanel={() => {}}
                toggleEditPanel={() => {}}
                togglePreviewPanel={() => {}}
              />
            </motion.div>
          )}
        </AnimatePresence>
        {activeTab !== "preview" && exportPreviewNeeded && (
          <div className="hidden" aria-hidden="true">
            <PreviewPanel
              sidePanelCollapsed={true}
              editPanelCollapsed={true}
              previewPanelCollapsed={false}
              toggleSidePanel={() => {}}
              toggleEditPanel={() => {}}
              togglePreviewPanel={() => {}}
            />
          </div>
        )}
      </div>

      {/* 底部导航栏 */}
      <div className="relative z-50 shrink-0 border-t bg-background pb-[env(safe-area-inset-bottom)] shadow-[0_-1px_3px_rgba(0,0,0,0.05)]">
        <div className="flex h-16 items-center justify-around">
          {renderNavItem("content", <FileText className="w-5 h-5" />, "内容")}
          {renderNavItem("style", <Palette className="w-5 h-5" />, "样式")}
          {renderNavItem("preview", <Eye className="w-5 h-5" />, "预览")}
          <button
            type="button"
            onClick={toggleAssistant}
            aria-label={t("tooltip")}
            className={cn(
              "relative flex flex-1 flex-col items-center justify-center px-4 py-2 transition-colors",
              isAssistantOpen
                ? "text-primary"
                : "text-muted-foreground hover:text-primary/80"
            )}
          >
            <div
              className={cn(
                "relative mb-1",
                isAssistantOpen && "scale-110 duration-200"
              )}
            >
              {isAnalyzing ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <Sparkles className="h-5 w-5" />
              )}
              {pendingSuggestionsCount > 0 && !isAssistantOpen && (
                <span className="absolute -right-1 -top-1 flex h-2.5 w-2.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500 ring-1 ring-background" />
                </span>
              )}
            </div>
            <span className="text-[10px] font-medium">AI</span>
            {isAssistantOpen && (
              <motion.div
                layoutId="mobile-ai-indicator"
                className="absolute top-0 h-1 w-12 rounded-b-full bg-primary"
              />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
