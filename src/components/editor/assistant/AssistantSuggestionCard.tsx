import React from "react";
import {
  Check,
  ChevronRight,
  Copy,
  Pencil,
  RotateCcw,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { AssistantSuggestion } from "@/lib/ai-assistant";
import type { Translator } from "@/i18n/compat/utils";

interface AssistantSuggestionCardProps {
  suggestion: AssistantSuggestion;
  liveOriginal: string;
  needsReapply: boolean;
  manualOpen: boolean;
  manualDraft: string;
  t: Translator;
  onAccept: (suggestion: AssistantSuggestion, overrideText?: string) => void;
  onReapply: (suggestion: AssistantSuggestion) => void;
  onReject: (suggestionId: string) => void;
  onRestore: (suggestionId: string) => void;
  onToggleManualEdit: (suggestion: AssistantSuggestion) => void;
  onManualDraftChange: (suggestionId: string, value: string) => void;
  onCloseManualEdit: (suggestionId: string) => void;
  onCopy: (text: string) => void;
  onLocateSection: (sectionId: string) => void;
}

export const AssistantSuggestionCard = React.memo(function AssistantSuggestionCard({
  suggestion,
  liveOriginal,
  needsReapply,
  manualOpen,
  manualDraft,
  t,
  onAccept,
  onReapply,
  onReject,
  onRestore,
  onToggleManualEdit,
  onManualDraftChange,
  onCloseManualEdit,
  onCopy,
  onLocateSection,
}: AssistantSuggestionCardProps) {
  const isPending = suggestion.status === "pending";
  const isAccepted = suggestion.status === "accepted";
  const isRejected = suggestion.status === "rejected";

  return (
    <div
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
            onClick={() => onAccept(suggestion)}
          >
            <Check className="h-3.5 w-3.5 mr-1" />
            {t("actions.accept")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs px-2.5"
            onClick={() => onReject(suggestion.id)}
          >
            <X className="h-3.5 w-3.5 mr-1" />
            {t("actions.reject")}
          </Button>
          <Button
            size="sm"
            variant={manualOpen ? "secondary" : "ghost"}
            className="h-7 text-xs px-2.5"
            onClick={() => onToggleManualEdit(suggestion)}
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
            onClick={() => onRestore(suggestion.id)}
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
            onClick={() => onReapply(suggestion)}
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
                onClick={() => onCopy(manualDraft)}
              >
                <Copy className="h-3 w-3 mr-1" />
                {t("manual.copy")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11px]"
                onClick={() => onLocateSection(suggestion.sectionId)}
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
            value={manualDraft}
            onChange={(e) => onManualDraftChange(suggestion.id, e.target.value)}
            rows={4}
            className="text-xs leading-relaxed bg-background"
          />
          <div className="flex items-center justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() => onCloseManualEdit(suggestion.id)}
            >
              {t("cancel")}
            </Button>
            <Button
              size="sm"
              className="h-7 text-xs"
              disabled={!manualDraft.trim()}
              onClick={() => onAccept(suggestion, manualDraft)}
            >
              <Check className="h-3.5 w-3.5 mr-1" />
              {t("manual.applyEdited")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
});
