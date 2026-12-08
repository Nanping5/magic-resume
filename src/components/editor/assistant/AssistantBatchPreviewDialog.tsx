import React from "react";
import { ArrowRight, CheckCheck, Layers } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AssistantSuggestion } from "@/lib/ai-assistant";
import type { Translator } from "@/i18n/compat/utils";

interface AssistantBatchPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pendingSuggestions: AssistantSuggestion[];
  selectedIds: string[];
  liveTextByTargetId: Record<string, string>;
  t: Translator;
  onSelectAll: () => void;
  onClearAll: () => void;
  onToggleSelection: (id: string) => void;
  onConfirmApply: () => void;
}

export function AssistantBatchPreviewDialog({
  open,
  onOpenChange,
  pendingSuggestions,
  selectedIds,
  liveTextByTargetId,
  t,
  onSelectAll,
  onClearAll,
  onToggleSelection,
  onConfirmApply,
}: AssistantBatchPreviewDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        overlayClassName="z-[70]"
        className="z-[70] w-[94vw] sm:max-w-[760px] max-h-[90dvh] p-4 sm:p-6 flex flex-col"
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
              selected: selectedIds.length,
              total: pendingSuggestions.length,
            })}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={onSelectAll}
            >
              {t("batchDialog.selectAll")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={onClearAll}
            >
              {t("batchDialog.clearAll")}
            </Button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto space-y-3 pr-1 py-1">
          {pendingSuggestions.map((suggestion) => {
            const checked = selectedIds.includes(suggestion.id);
            const liveOriginal =
              liveTextByTargetId[suggestion.targetId] ?? suggestion.originalText;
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
                    onChange={() => onToggleSelection(suggestion.id)}
                    className="h-4 w-4 rounded border-border accent-primary shrink-0"
                  />
                  <Badge variant="secondary" className="text-[10px]">
                    {suggestion.sectionLabel}
                  </Badge>
                  <span className="text-xs font-medium text-foreground truncate">
                    {suggestion.itemLabel} — {suggestion.title}
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pl-0 sm:pl-6 text-xs">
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
            onClick={() => onOpenChange(false)}
          >
            {t("cancel")}
          </Button>
          <Button
            size="sm"
            disabled={selectedIds.length === 0}
            onClick={onConfirmApply}
          >
            <CheckCheck className="h-4 w-4 mr-1.5" />
            {t("batchDialog.confirmApply", {
              count: selectedIds.length,
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
