import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Check,
  CheckCheck,
  ChevronRight,
  Copy,
  FileSearch,
  Layers,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Target,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { useRouter } from "@/lib/navigation";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet-no-overlay";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useResumeStore } from "@/store/useResumeStore";
import { useAIConfigStore } from "@/store/useAIConfigStore";
import { useAIAssistantStore } from "@/store/useAIAssistantStore";
import { getTaskModel, OFFICIAL_AI_PROVIDER } from "@/config/ai-models";
import {
  MODE_SKILLS_MAP,
  buildBatchResumePatch,
  buildResumePatchForSuggestion,
  extractEditableResumeUnits,
  getLiveUnitPlainText,
  type AssistantMode,
  type AssistantSuggestion,
} from "@/lib/ai-assistant";

const MODE_META: Array<{
  id: AssistantMode;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "quick-optimize", icon: Zap },
  { id: "jd-tailor", icon: Target },
  { id: "quantify", icon: BarChart3 },
  { id: "ats-audit", icon: FileSearch },
  { id: "custom", icon: SlidersHorizontal },
];

const normalizeComparisonText = (value: string) =>
  value.replace(/\s+/g, " ").trim();

export function AIAssistantWindow() {
  const t = useTranslations("aiAssistant");
  const locale = useLocale();
  const router = useRouter();

  const activeResume = useResumeStore((state) => state.activeResume);
  const updateResume = useResumeStore((state) => state.updateResume);
  const setActiveSection = useResumeStore((state) => state.setActiveSection);

  const aiConfig = useAIConfigStore();
  const loadOfficialAI = useAIConfigStore((state) => state.loadOfficialAI);

  const {
    isOpen,
    mode,
    jobDescription,
    customInstruction,
    isAnalyzing,
    error,
    result,
    closeAssistant,
    setMode,
    setJobDescription,
    setCustomInstruction,
    cancelAnalysis,
    runAnalysis,
    setSuggestionStatus,
    markSuggestionsStatus,
  } = useAIAssistantStore();

  const [manualOpenIds, setManualOpenIds] = useState<Record<string, boolean>>({});
  const [manualDrafts, setManualDrafts] = useState<Record<string, string>>({});
  const [batchPreviewOpen, setBatchPreviewOpen] = useState(false);
  const [batchSelectedIds, setBatchSelectedIds] = useState<string[]>([]);

  useEffect(() => {
    if (isOpen && !aiConfig.officialAILoaded) {
      void loadOfficialAI();
    }
  }, [isOpen, aiConfig.officialAILoaded, loadOfficialAI]);

  // Reset manual editors when a fresh analysis result arrives
  useEffect(() => {
    setManualOpenIds({});
    setManualDrafts({});
    setBatchPreviewOpen(false);
    setBatchSelectedIds([]);
  }, [result?.analyzedAt]);

  const editableUnits = useMemo(
    () => extractEditableResumeUnits(activeResume),
    [activeResume]
  );
  const isEmptyResume = editableUnits.length === 0;
  const textModel = getTaskModel(aiConfig, "text");

  const suggestions = result?.suggestions ?? [];
  const pendingSuggestions = useMemo(
    () => suggestions.filter((item) => item.status === "pending"),
    [suggestions]
  );
  const acceptedCount = useMemo(
    () => suggestions.filter((item) => item.status === "accepted").length,
    [suggestions]
  );

  const activeSkills = MODE_SKILLS_MAP[mode];

  const handleAnalyze = async () => {
    await runAnalysis(activeResume, locale);
  };

  const handleAcceptSuggestion = (
    suggestion: AssistantSuggestion,
    overrideText?: string
  ) => {
    if (!activeResume) return;
    const patch = buildResumePatchForSuggestion(
      activeResume,
      suggestion,
      overrideText
    );
    if (!patch) {
      toast.error(t("toast.targetMissing"));
      return;
    }
    updateResume(activeResume.id, patch, { splitHistoryGroup: true });
    setSuggestionStatus(suggestion.id, "accepted");
    setManualOpenIds((prev) => ({ ...prev, [suggestion.id]: false }));
    toast.success(t("toast.appliedSingle"));
  };

  const handleRejectSuggestion = (suggestionId: string) => {
    setSuggestionStatus(suggestionId, "rejected");
    setManualOpenIds((prev) => ({ ...prev, [suggestionId]: false }));
  };

  const handleRestoreSuggestion = (suggestionId: string) => {
    setSuggestionStatus(suggestionId, "pending");
  };

  const handleToggleManualEdit = (suggestion: AssistantSuggestion) => {
    const nextOpen = !manualOpenIds[suggestion.id];
    if (nextOpen && manualDrafts[suggestion.id] === undefined) {
      setManualDrafts((drafts) => ({
        ...drafts,
        [suggestion.id]: suggestion.suggestedText,
      }));
    }
    setManualOpenIds((prev) => ({ ...prev, [suggestion.id]: nextOpen }));
  };

  const handleCopySuggestion = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("toast.copied"));
    } catch {
      toast.error(t("toast.copyFailed"));
    }
  };

  const handleLocateSection = (sectionId: string) => {
    setActiveSection(sectionId);
    document.dispatchEvent(new CustomEvent("ensure-edit-panel-open"));
    toast.info(t("toast.locatedSection"));
  };

  const openBatchPreview = () => {
    setBatchSelectedIds(pendingSuggestions.map((item) => item.id));
    setBatchPreviewOpen(true);
  };

  const toggleBatchSelection = (id: string) => {
    setBatchSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleConfirmBatchApply = () => {
    if (!activeResume || batchSelectedIds.length === 0) return;
    const selected = pendingSuggestions.filter((item) =>
      batchSelectedIds.includes(item.id)
    );
    if (selected.length === 0) return;

    const { patch, appliedIds } = buildBatchResumePatch(activeResume, selected);
    if (appliedIds.length === 0) {
      toast.error(t("toast.targetMissing"));
      return;
    }

    updateResume(activeResume.id, patch, { splitHistoryGroup: true });
    markSuggestionsStatus(appliedIds, "accepted");
    setBatchPreviewOpen(false);
    toast.success(t("toast.appliedBatch", { count: appliedIds.length }));
  };

  const resolveErrorMessage = (code: string, fallback?: string) => {
    switch (code) {
      case "emptyResume":
        return t("errors.emptyResume");
      case "jdRequired":
        return t("errors.jdRequired");
      case "instructionRequired":
        return t("errors.instructionRequired");
      case "configRequired":
        return t("errors.configRequired");
      case "rateLimited":
        return t("errors.rateLimited");
      case "timeout":
        return t("errors.timeout");
      case "invalidOutput":
        return t("errors.invalidOutput");
      case "networkError":
        return t("errors.networkError");
      case "quotaExceeded":
        return t("errors.quotaExceeded");
      case "globalQuotaExceeded":
        return t("errors.globalQuotaExceeded");
      case "unauthorized":
        return t("errors.unauthorized");
      case "invalidEndpoint":
        return t("errors.invalidEndpoint");
      case "modelOrEndpointError":
        return t("errors.modelOrEndpointError");
      case "refused":
        return t("errors.refused");
      case "truncatedOutput":
        return t("errors.truncatedOutput");
      default:
        return fallback || t("errors.generic");
    }
  };

  const customPresetPrompts = [
    t("customPresets.conciseOnePage"),
    t("customPresets.highlightImpact"),
    t("customPresets.polishEnglish"),
  ];

  return (
    <>
      <Sheet
        open={isOpen}
        onOpenChange={(open) => {
          if (!open) closeAssistant();
        }}
        modal={false}
      >
        <SheetContent
          side="right"
          onInteractOutside={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => event.preventDefault()}
          className="z-[45] w-[95vw] sm:w-[520px] sm:max-w-[540px] p-0 flex flex-col border-l border-border/80 shadow-2xl bg-background"
        >
          {/* Header */}
          <SheetHeader className="px-5 py-4 border-b border-border/70 shrink-0 space-y-1 text-left">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-foreground text-background text-[11px] font-bold tracking-tight">
                  AI
                </div>
                <div className="min-w-0">
                  <SheetTitle className="text-base font-semibold leading-tight flex items-center gap-2">
                    <span>{t("title")}</span>
                    <Badge
                      variant="secondary"
                      className="text-[10px] font-medium px-1.5 py-0 h-4.5"
                    >
                      ResumeSkills
                    </Badge>
                  </SheetTitle>
                </div>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 shrink-0"
                onClick={closeAssistant}
                aria-label={t("close")}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <SheetDescription className="text-xs text-muted-foreground leading-relaxed">
              {t("subtitle")}
            </SheetDescription>
          </SheetHeader>

          {/* Main scrollable body */}
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
            {/* Active AI Model status strip */}
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/35 px-3 py-2 text-xs">
              {textModel ? (
                <>
                  <div className="flex items-center gap-2 min-w-0">
                    <Sparkles className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="truncate text-foreground/90 font-medium">
                      {textModel.provider === OFFICIAL_AI_PROVIDER
                        ? `${t("modelOfficial")} · ${textModel.name || textModel.model}`
                        : textModel.name || textModel.model}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground transition-colors shrink-0 inline-flex items-center gap-1"
                    onClick={() => router.push("/app/dashboard/ai")}
                  >
                    <Settings className="h-3 w-3" />
                    <span>{t("configureModel")}</span>
                  </button>
                </>
              ) : (
                <div className="flex items-center justify-between gap-2 w-full">
                  <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>{t("errors.configRequired")}</span>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-xs shrink-0"
                    onClick={() => router.push("/app/dashboard/ai")}
                  >
                    {t("goConfigure")}
                  </Button>
                </div>
              )}
            </div>

            {/* Empty resume warning */}
            {isEmptyResume && (
              <div className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2.5">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-medium">{t("emptyResumeTitle")}</p>
                  <p className="text-amber-700/90 dark:text-amber-300/80 leading-relaxed">
                    {t("errors.emptyResume")}
                  </p>
                </div>
              </div>
            )}

            {/* Mode selector */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-foreground">
                  {t("modeLabel")}
                </label>
                <span className="text-[11px] text-muted-foreground">
                  {t("analyzableUnits", { count: editableUnits.length })}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {MODE_META.map(({ id, icon: Icon }) => {
                  const selected = mode === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setMode(id)}
                      className={cn(
                        "flex flex-col items-start gap-1 rounded-lg border px-2.5 py-2 text-left transition-all",
                        selected
                          ? "border-primary bg-primary/8 text-foreground shadow-sm ring-1 ring-primary/20"
                          : "border-border/70 bg-card hover:bg-muted/50 text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <div className="flex items-center gap-1.5">
                        <Icon
                          className={cn(
                            "h-3.5 w-3.5 shrink-0",
                            selected ? "text-primary" : "text-muted-foreground"
                          )}
                        />
                        <span className="text-xs font-medium leading-tight">
                          {t(`modes.${id}.label`)}
                        </span>
                      </div>
                      <span className="text-[11px] leading-snug text-muted-foreground line-clamp-2">
                        {t(`modes.${id}.shortDesc`)}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Active ResumeSkills attribution strip */}
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-[11px] text-muted-foreground">
                  {t("activeSkillsLabel")}
                </span>
                {activeSkills.map((skillId) => (
                  <Badge
                    key={skillId}
                    variant="outline"
                    className="text-[10px] font-mono px-1.5 py-0 h-5 bg-muted/40"
                  >
                    {skillId}
                  </Badge>
                ))}
              </div>
            </div>

            {/* JD Input for jd-tailor */}
            {mode === "jd-tailor" && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="ai-assistant-jd"
                    className="text-xs font-medium text-foreground"
                  >
                    {t("jdLabel")}
                  </label>
                  <span className="text-[11px] text-muted-foreground">
                    {jobDescription.length} / 12000
                  </span>
                </div>
                <Textarea
                  id="ai-assistant-jd"
                  value={jobDescription}
                  onChange={(e) => setJobDescription(e.target.value)}
                  placeholder={t("jdPlaceholder")}
                  rows={5}
                  className="text-xs leading-relaxed resize-y"
                />
              </div>
            )}

            {/* Custom Instruction Input for custom */}
            {mode === "custom" && (
              <div className="space-y-2">
                <label
                  htmlFor="ai-assistant-custom"
                  className="text-xs font-medium text-foreground block"
                >
                  {t("customLabel")}
                </label>
                <Textarea
                  id="ai-assistant-custom"
                  value={customInstruction}
                  onChange={(e) => setCustomInstruction(e.target.value)}
                  placeholder={t("customPlaceholder")}
                  rows={4}
                  className="text-xs leading-relaxed resize-y"
                />
                <div className="flex flex-wrap gap-1.5">
                  {customPresetPrompts.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setCustomInstruction(preset)}
                      className="rounded-full border border-border/80 bg-muted/40 hover:bg-muted px-2.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Action bar */}
            <div className="flex items-center gap-2">
              <Button
                className="flex-1 h-9 text-xs font-medium"
                disabled={isAnalyzing || isEmptyResume}
                onClick={handleAnalyze}
              >
                {isAnalyzing ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                    {t("analyzing")}
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5 mr-1.5" />
                    {result ? t("reanalyze") : t("startAnalysis")}
                  </>
                )}
              </Button>
              {isAnalyzing && (
                <Button
                  variant="outline"
                  className="h-9 text-xs"
                  onClick={cancelAnalysis}
                >
                  {t("cancel")}
                </Button>
              )}
            </div>

            {/* Error Alert */}
            {error && (
              <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50/80 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300 space-y-2">
                <div className="flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <p className="leading-relaxed">
                    {resolveErrorMessage(error.code, error.message)}
                  </p>
                </div>
                <div className="flex items-center gap-2 pl-6">
                  {error.code === "configRequired" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      onClick={() => router.push("/app/dashboard/ai")}
                    >
                      {t("goConfigure")}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      onClick={handleAnalyze}
                      disabled={isAnalyzing || isEmptyResume}
                    >
                      <RefreshCw className="h-3 w-3 mr-1" />
                      {t("retry")}
                    </Button>
                  )}
                </div>
              </div>
            )}

            {/* Analysis Results */}
            {result && (
              <div className="space-y-4 pt-1">
                {/* Summary Card */}
                <div className="rounded-xl border border-border/80 bg-muted/30 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">
                      {t("summaryTitle")}
                    </span>
                    {typeof result.matchScore === "number" && (
                      <Badge
                        variant="secondary"
                        className={cn(
                          "text-xs font-semibold",
                          result.matchScore >= 80
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : result.matchScore >= 60
                              ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                              : "bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300"
                        )}
                      >
                        {t("matchScore", { score: result.matchScore })}
                      </Badge>
                    )}
                  </div>
                  {result.summary && (
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {result.summary}
                    </p>
                  )}
                  {result.missingKeywords.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <span className="text-[11px] font-medium text-foreground/80 block">
                        {t("missingKeywordsLabel")}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {result.missingKeywords.map((kw) => (
                          <Badge
                            key={kw}
                            variant="outline"
                            className="text-[11px] font-normal bg-background"
                          >
                            + {kw}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Batch Action Bar */}
                {suggestions.length > 0 && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-card px-3 py-2">
                    <div className="text-xs text-muted-foreground">
                      {t("suggestionsProgress", {
                        total: suggestions.length,
                        pending: pendingSuggestions.length,
                        accepted: acceptedCount,
                      })}
                    </div>
                    {pendingSuggestions.length > 0 && (
                      <Button
                        size="sm"
                        variant="default"
                        className="h-7 text-xs px-2.5"
                        onClick={openBatchPreview}
                      >
                        <Layers className="h-3.5 w-3.5 mr-1.5" />
                        {t("batchPreviewButton", {
                          count: pendingSuggestions.length,
                        })}
                      </Button>
                    )}
                  </div>
                )}

                {/* Empty suggestions notice */}
                {suggestions.length === 0 && (
                  <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 p-4 text-center space-y-1">
                    <CheckCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400 mx-auto" />
                    <p className="text-xs font-medium text-foreground">
                      {t("noSuggestionsTitle")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t("noSuggestionsDesc")}
                    </p>
                  </div>
                )}

                {/* Suggestion Cards */}
                <div className="space-y-3">
                  {suggestions.map((suggestion) => {
                    const isPending = suggestion.status === "pending";
                    const isAccepted = suggestion.status === "accepted";
                    const isRejected = suggestion.status === "rejected";
                    const manualOpen = Boolean(manualOpenIds[suggestion.id]);
                    const currentLiveText = getLiveUnitPlainText(
                      activeResume,
                      suggestion.targetId
                    );
                    const liveOriginal =
                      currentLiveText ?? suggestion.originalText;
                    const needsReapply =
                      isAccepted &&
                      currentLiveText !== null &&
                      normalizeComparisonText(currentLiveText) !==
                        normalizeComparisonText(suggestion.suggestedText);

                    return (
                      <div
                        key={suggestion.id}
                        className={cn(
                          "rounded-xl border p-3.5 space-y-3 transition-colors",
                          isAccepted &&
                            "border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/30 dark:bg-emerald-950/15",
                          isRejected && "border-border/50 bg-muted/20 opacity-75",
                          isPending && "border-border/80 bg-card"
                        )}
                      >
                        {/* Card header */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge
                                variant="secondary"
                                className="text-[10px] px-1.5 py-0 h-5"
                              >
                                {suggestion.sectionLabel}
                              </Badge>
                              <span className="text-[11px] text-muted-foreground truncate">
                                {suggestion.itemLabel}
                              </span>
                              <Badge
                                variant="outline"
                                className="text-[10px] font-mono px-1.5 py-0 h-5"
                              >
                                {suggestion.skillId}
                              </Badge>
                            </div>
                            <h4 className="text-xs font-semibold text-foreground leading-snug">
                              {suggestion.title}
                            </h4>
                          </div>

                          {isAccepted && (
                            <Badge className="bg-emerald-600 text-white text-[10px] shrink-0">
                              <Check className="h-3 w-3 mr-0.5" />
                              {t("status.accepted")}
                            </Badge>
                          )}
                          {isRejected && (
                            <Badge
                              variant="outline"
                              className="text-[10px] text-muted-foreground shrink-0"
                            >
                              {t("status.rejected")}
                            </Badge>
                          )}
                        </div>

                        {suggestion.reason && (
                          <p className="text-xs text-muted-foreground leading-relaxed">
                            {suggestion.reason}
                          </p>
                        )}

                        {/* Before / After Diff Preview */}
                        <div className="space-y-2 text-xs">
                          <div className="rounded-lg border border-red-200/70 dark:border-red-900/50 bg-red-50/50 dark:bg-red-950/20 p-2.5 space-y-1">
                            <div className="text-[10px] font-semibold uppercase tracking-wide text-red-700 dark:text-red-300">
                              {t("diff.original")}
                            </div>
                            <div className="whitespace-pre-wrap leading-relaxed text-foreground/80">
                              {isAccepted ? suggestion.originalText : liveOriginal}
                            </div>
                          </div>
                          <div className="rounded-lg border border-emerald-200/80 dark:border-emerald-900/50 bg-emerald-50/50 dark:bg-emerald-950/20 p-2.5 space-y-1">
                            <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                              {t("diff.suggested")}
                            </div>
                            <div className="whitespace-pre-wrap leading-relaxed text-foreground">
                              {suggestion.suggestedText}
                            </div>
                          </div>
                        </div>

                        {/* Actions */}
                        {isPending && (
                          <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            <Button
                              size="sm"
                              className="h-7 text-xs px-2.5"
                              onClick={() => handleAcceptSuggestion(suggestion)}
                            >
                              <Check className="h-3.5 w-3.5 mr-1" />
                              {t("actions.accept")}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs px-2.5"
                              onClick={() => handleRejectSuggestion(suggestion.id)}
                            >
                              <X className="h-3.5 w-3.5 mr-1" />
                              {t("actions.reject")}
                            </Button>
                            <Button
                              size="sm"
                              variant={manualOpen ? "secondary" : "ghost"}
                              className="h-7 text-xs px-2.5"
                              onClick={() => handleToggleManualEdit(suggestion)}
                            >
                              <Pencil className="h-3 w-3 mr-1" />
                              {t("actions.manualEdit")}
                            </Button>
                          </div>
                        )}

                        {isRejected && (
                          <div className="flex items-center gap-2">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 text-xs px-2 text-muted-foreground"
                              onClick={() => handleRestoreSuggestion(suggestion.id)}
                            >
                              <RotateCcw className="h-3 w-3 mr-1" />
                              {t("actions.restore")}
                            </Button>
                          </div>
                        )}

                        {isAccepted && needsReapply && (
                          <div className="flex items-center gap-2">
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs px-2.5"
                              onClick={() => handleAcceptSuggestion(suggestion)}
                            >
                              <RotateCcw className="h-3 w-3 mr-1" />
                              {t("actions.reapply")}
                            </Button>
                          </div>
                        )}

                        {/* Manual Edit Reference / Inline Tweak Box */}
                        {manualOpen && isPending && (
                          <div className="rounded-lg border border-border bg-muted/35 p-3 space-y-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-medium text-foreground">
                                {t("manual.title")}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-6 px-2 text-[11px]"
                                  onClick={() =>
                                    handleCopySuggestion(
                                      manualDrafts[suggestion.id] ??
                                        suggestion.suggestedText
                                    )
                                  }
                                >
                                  <Copy className="h-3 w-3 mr-1" />
                                  {t("manual.copy")}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-6 px-2 text-[11px]"
                                  onClick={() =>
                                    handleLocateSection(suggestion.sectionId)
                                  }
                                >
                                  {t("manual.locateSection")}
                                  <ChevronRight className="h-3 w-3 ml-0.5" />
                                </Button>
                              </div>
                            </div>
                            <p className="text-[11px] text-muted-foreground leading-relaxed">
                              {t("manual.hint")}
                            </p>
                            <Textarea
                              value={
                                manualDrafts[suggestion.id] ??
                                suggestion.suggestedText
                              }
                              onChange={(e) =>
                                setManualDrafts((prev) => ({
                                  ...prev,
                                  [suggestion.id]: e.target.value,
                                }))
                              }
                              rows={4}
                              className="text-xs leading-relaxed bg-background"
                            />
                            <div className="flex items-center justify-end gap-2">
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs"
                                onClick={() =>
                                  setManualOpenIds((prev) => ({
                                    ...prev,
                                    [suggestion.id]: false,
                                  }))
                                }
                              >
                                {t("cancel")}
                              </Button>
                              <Button
                                size="sm"
                                className="h-7 text-xs"
                                disabled={
                                  !(
                                    manualDrafts[suggestion.id] ??
                                    suggestion.suggestedText
                                  ).trim()
                                }
                                onClick={() =>
                                  handleAcceptSuggestion(
                                    suggestion,
                                    manualDrafts[suggestion.id] ??
                                      suggestion.suggestedText
                                  )
                                }
                              >
                                <Check className="h-3.5 w-3.5 mr-1" />
                                {t("manual.applyEdited")}
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* Batch Preview & Confirmation Dialog */}
      <Dialog open={batchPreviewOpen} onOpenChange={setBatchPreviewOpen}>
        <DialogContent
          overlayClassName="z-[70]"
          className="z-[70] w-[92vw] sm:max-w-[760px] max-h-[85vh] flex flex-col"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Layers className="h-4 w-4 text-primary" />
              {t("batchDialog.title")}
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed">
              {t("batchDialog.description")}
            </DialogDescription>
          </DialogHeader>

          <div className="flex items-center justify-between py-1 border-b border-border/60 text-xs">
            <span className="text-muted-foreground">
              {t("batchDialog.selectedCount", {
                selected: batchSelectedIds.length,
                total: pendingSuggestions.length,
              })}
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() =>
                  setBatchSelectedIds(pendingSuggestions.map((s) => s.id))
                }
              >
                {t("batchDialog.selectAll")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => setBatchSelectedIds([])}
              >
                {t("batchDialog.clearAll")}
              </Button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto space-y-3 pr-1 py-1">
            {pendingSuggestions.map((suggestion) => {
              const checked = batchSelectedIds.includes(suggestion.id);
              const liveOriginal =
                getLiveUnitPlainText(activeResume, suggestion.targetId) ??
                suggestion.originalText;
              return (
                <label
                  key={suggestion.id}
                  className={cn(
                    "block rounded-lg border p-3 space-y-2 cursor-pointer transition-colors",
                    checked
                      ? "border-primary/60 bg-primary/[0.03]"
                      : "border-border/70 bg-muted/20 opacity-75"
                  )}
                >
                  <div className="flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleBatchSelection(suggestion.id)}
                      className="h-4 w-4 rounded border-border accent-primary shrink-0"
                    />
                    <Badge variant="secondary" className="text-[10px]">
                      {suggestion.sectionLabel}
                    </Badge>
                    <span className="text-xs font-medium text-foreground truncate">
                      {suggestion.itemLabel} — {suggestion.title}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pl-6 text-xs">
                    <div className="rounded-md border border-red-200/70 dark:border-red-900/50 bg-red-50/40 dark:bg-red-950/20 p-2 whitespace-pre-wrap leading-relaxed text-foreground/75">
                      <div className="text-[10px] font-semibold text-red-700 dark:text-red-300 mb-1">
                        {t("diff.original")}
                      </div>
                      {liveOriginal}
                    </div>
                    <div className="rounded-md border border-emerald-200/70 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20 p-2 whitespace-pre-wrap leading-relaxed text-foreground">
                      <div className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 mb-1 flex items-center gap-1">
                        <ArrowRight className="h-3 w-3" />
                        {t("diff.suggested")}
                      </div>
                      {suggestion.suggestedText}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>

          <DialogFooter className="pt-2 border-t border-border/60 gap-2 sm:gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setBatchPreviewOpen(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              size="sm"
              disabled={batchSelectedIds.length === 0}
              onClick={handleConfirmBatchApply}
            >
              <CheckCheck className="h-4 w-4 mr-1.5" />
              {t("batchDialog.confirmApply", {
                count: batchSelectedIds.length,
              })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
