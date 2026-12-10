import { create } from "zustand";
import { getTaskModel, toAIConnection } from "@/config/ai-models";
import { fetchAIClient } from "@/lib/ai-client";
import {
  extractEditableResumeUnits,
  type AssistantAnalysisResult,
  type AssistantMode,
  type SuggestionStatus,
} from "@/lib/ai-assistant";
import { useAIConfigStore } from "@/store/useAIConfigStore";
import { registerSessionResetListener, useAuthStore } from "@/store/useAuthStore";
import type { ResumeData } from "@/types/resume";

export interface AssistantErrorState {
  code: string;
  message?: string;
}

interface AIAssistantStore {
  isOpen: boolean;
  resumeId: string | null;
  mode: AssistantMode;
  jobDescription: string;
  customInstruction: string;
  isAnalyzing: boolean;
  error: AssistantErrorState | null;
  result: AssistantAnalysisResult | null;
  appliedTextById: Record<string, string>;

  openAssistant: (mode?: AssistantMode) => void;
  closeAssistant: () => void;
  toggleAssistant: () => void;
  setMode: (mode: AssistantMode) => void;
  setJobDescription: (jd: string) => void;
  setCustomInstruction: (instruction: string) => void;
  syncResumeContext: (resumeId: string | null) => void;
  clearError: () => void;
  clearResult: () => void;
  cancelAnalysis: () => void;
  runAnalysis: (resume: ResumeData | null, locale: string) => Promise<boolean>;
  setSuggestionStatus: (suggestionId: string, status: SuggestionStatus) => void;
  markSuggestionsStatus: (suggestionIds: string[], status: SuggestionStatus) => void;
  setAppliedText: (suggestionId: string, text: string) => void;
  setAppliedTexts: (entries: Record<string, string>) => void;
}

let activeController: AbortController | null = null;

export const useAIAssistantStore = create<AIAssistantStore>((set, get) => ({
  isOpen: false,
  resumeId: null,
  mode: "quick-optimize",
  jobDescription: "",
  customInstruction: "",
  isAnalyzing: false,
  error: null,
  result: null,
  appliedTextById: {},

  openAssistant: (mode) =>
    set((state) => ({
      isOpen: true,
      mode: mode ?? state.mode,
    })),

  closeAssistant: () => set({ isOpen: false }),

  toggleAssistant: () => set((state) => ({ isOpen: !state.isOpen })),

  setMode: (mode) => set({ mode, error: null }),

  setJobDescription: (jobDescription) =>
    set((state) => ({
      jobDescription,
      error: state.error?.code === "jdRequired" ? null : state.error,
    })),

  setCustomInstruction: (customInstruction) =>
    set((state) => ({
      customInstruction,
      error: state.error?.code === "instructionRequired" ? null : state.error,
    })),

  syncResumeContext: (resumeId) => {
    const prev = get().resumeId;
    if (prev === resumeId) return;
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
    set({
      resumeId,
      isAnalyzing: false,
      error: null,
      result: null,
      appliedTextById: {},
    });
  },

  clearError: () => set({ error: null }),

  clearResult: () => set({ result: null, error: null, appliedTextById: {} }),

  cancelAnalysis: () => {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
    set({ isAnalyzing: false });
  },

  runAnalysis: async (resume, locale) => {
    const state = get();
    const { mode, jobDescription, customInstruction } = state;

    if (!resume) {
      set({ error: { code: "emptyResume" } });
      return false;
    }

    const units = extractEditableResumeUnits(resume);
    if (units.length === 0) {
      set({ error: { code: "emptyResume" } });
      return false;
    }

    if (mode === "jd-tailor" && !jobDescription.trim()) {
      set({ error: { code: "jdRequired" } });
      return false;
    }

    if (mode === "custom" && !customInstruction.trim()) {
      set({ error: { code: "instructionRequired" } });
      return false;
    }

    const expectedResumeId = resume.id;

    if (activeController) {
      activeController.abort();
    }
    const controller = new AbortController();
    activeController = controller;

    set({
      resumeId: expectedResumeId,
      isAnalyzing: true,
      error: null,
    });

    try {
      const aiConfig = useAIConfigStore.getState();
      if (!aiConfig.officialAILoaded) {
        await aiConfig.loadOfficialAI();
      }

      if (
        activeController !== controller ||
        controller.signal.aborted ||
        get().resumeId !== expectedResumeId
      ) {
        return false;
      }

      const freshConfig = useAIConfigStore.getState();
      const profile = getTaskModel(freshConfig, "text");
      if (!profile) {
        set({
          isAnalyzing: false,
          error: { code: "configRequired" },
        });
        return false;
      }

      const connection = toAIConnection(profile);
      const response = await fetchAIClient(connection, "/api/ai-assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          connection,
          mode,
          locale,
          units: units.map((unit) => ({
            targetId: unit.targetId,
            sectionId: unit.sectionId,
            sectionLabel: unit.sectionLabel,
            itemLabel: unit.itemLabel,
            fieldType: unit.fieldType,
            plainText: unit.plainText,
          })),
          jobDescription: mode === "jd-tailor" ? jobDescription.trim() : undefined,
          customInstruction:
            mode === "custom" ? customInstruction.trim() : undefined,
        }),
      });

      const payload = await response.json().catch(() => ({}));

      if (
        activeController !== controller ||
        controller.signal.aborted ||
        get().resumeId !== expectedResumeId
      ) {
        return false;
      }

      if (!response.ok) {
        const message =
          typeof payload?.error?.message === "string"
            ? payload.error.message
            : typeof payload?.message === "string"
              ? payload.message
              : undefined;
        const explicitCode =
          typeof payload?.code === "string"
            ? payload.code
            : typeof payload?.error?.code === "string"
              ? payload.error.code
              : typeof payload?.error === "string"
                ? payload.error
                : null;
        // Only treat 401 as an app session expiry when the server returned app-level
        // `unauthorized` (or no provider error code). Third-party BYOK provider 401s
        // return `{ code: "authenticationFailed" }` and MUST NOT log the user out!
        if (
          response.status === 401 &&
          (!explicitCode || explicitCode === "unauthorized")
        ) {
          useAuthStore.getState().handleUnauthorized();
          return false;
        }
        const code =
          explicitCode ??
          (response.status === 429 ? "rateLimited" : "requestFailed");
        set({
          isAnalyzing: false,
          error: { code, message },
        });
        return false;
      }

      if (!Array.isArray(payload?.suggestions)) {
        set({
          isAnalyzing: false,
          error: { code: "invalidOutput" },
        });
        return false;
      }

      set({
        isAnalyzing: false,
        error: null,
        result: payload as AssistantAnalysisResult,
        appliedTextById: {},
      });
      return true;
    } catch (error) {
      if (
        activeController !== controller ||
        controller.signal.aborted ||
        get().resumeId !== expectedResumeId
      ) {
        return false;
      }
      const isAbort =
        error instanceof Error &&
        (error.name === "AbortError" || error.name === "TimeoutError");
      set({
        isAnalyzing: false,
        error: {
          code: isAbort ? "timeout" : "networkError",
          message: error instanceof Error ? error.message : undefined,
        },
      });
      return false;
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
    }
  },

  setSuggestionStatus: (suggestionId, status) =>
    set((state) => {
      if (!state.result) return state;
      return {
        result: {
          ...state.result,
          suggestions: state.result.suggestions.map((item) =>
            item.id === suggestionId ? { ...item, status } : item
          ),
        },
      };
    }),

  markSuggestionsStatus: (suggestionIds, status) =>
    set((state) => {
      if (!state.result || suggestionIds.length === 0) return state;
      const idSet = new Set(suggestionIds);
      return {
        result: {
          ...state.result,
          suggestions: state.result.suggestions.map((item) =>
            idSet.has(item.id) ? { ...item, status } : item
          ),
        },
      };
    }),

  setAppliedText: (suggestionId, text) =>
    set((state) => ({
      appliedTextById: {
        ...state.appliedTextById,
        [suggestionId]: text,
      },
    })),

  setAppliedTexts: (entries) =>
    set((state) => ({
      appliedTextById: {
        ...state.appliedTextById,
        ...entries,
      },
    })),
}));

registerSessionResetListener(() => {
  if (activeController) {
    activeController.abort();
    activeController = null;
  }
  useAIAssistantStore.setState({
    isOpen: false,
    resumeId: null,
    mode: "quick-optimize",
    jobDescription: "",
    customInstruction: "",
    isAnalyzing: false,
    error: null,
    result: null,
    appliedTextById: {},
  });
});
