import { create } from "zustand";
import {
  createJSONStorage,
  persist,
  type PersistStorage,
} from "zustand/middleware";
import {
  canModelParsePdf,
  getModelPdfMode,
  getTaskModel,
  inferPdfModeForProtocol,
  isModelConfigured,
  modelSupportsPdf,
  OFFICIAL_AI_PROVIDER,
  profileAuthMethod,
  type AIModelProfile,
  type AIProtocol,
  type AISettingsData,
  type PdfSupportMode,
} from "@/config/ai-models";
import { migrateAISettings } from "./ai-config-migration";
import { registerSessionResetListener } from "./useAuthStore";

export interface OfficialAIPublicModel {
  id: string;
  slot: string;
  name: string;
  protocol: AIProtocol;
  supportsPdf: boolean;
  pdfMode: PdfSupportMode;
  recommended?: boolean;
}

export interface OfficialAIPublicStatus {
  enabled: boolean;
  displayName: string;
  description: string;
  models: OfficialAIPublicModel[];
  defaultTextModelId: string | null;
  defaultPdfModelId: string | null;
  mineruEnabled?: boolean;
  mineruAllowByok?: boolean;
  quota?: {
    userUsed: number;
    userLimit: number;
    userRemaining: number;
    dateUtc: string;
  };
}

const NOOP_STORAGE = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

const EMPTY_OFFICIAL_AI: OfficialAIPublicStatus = {
  enabled: false,
  displayName: "Nam简历 官方免费 AI",
  description: "",
  models: [],
  defaultTextModelId: null,
  defaultPdfModelId: null,
  mineruEnabled: false,
};

interface AIConfigState extends AISettingsData {
  officialAI: OfficialAIPublicStatus;
  officialAILoaded: boolean;
  officialAILoading: boolean;
  userExplicitTextUnassigned: boolean;
  userExplicitPdfUnassigned: boolean;

  loadOfficialAI: (options?: { force?: boolean }) => Promise<void>;
  applyOfficialAIStatus: (status: OfficialAIPublicStatus) => void;
  saveModel: (profile: AIModelProfile) => void;
  deleteModel: (id: string) => void;
  assignModel: (task: "text" | "pdf", id: string | null) => void;
  markNeedsReauth: (provider: AIModelProfile["provider"], generation: number) => void;
  isConfigured: () => boolean;
}

function toOfficialProfile(item: OfficialAIPublicModel): AIModelProfile {
  return {
    id: item.id,
    provider: OFFICIAL_AI_PROVIDER,
    protocol: item.protocol,
    name: item.name,
    apiKey: "",
    model: item.slot,
    baseUrl: "",
    supportsPdf: item.supportsPdf && item.pdfMode !== "none",
    pdfMode: item.pdfMode,
    capabilitySource: "official",
  };
}

function normalizeModelProfile(
  profile: AIModelProfile,
  previous?: AIModelProfile,
): AIModelProfile {
  if (profile.provider === OFFICIAL_AI_PROVIDER) {
    const pdfMode = profile.pdfMode ?? (profile.supportsPdf ? "image" : "none");
    return {
      ...profile,
      name: profile.name.trim(),
      apiKey: "",
      baseUrl: "",
      supportsPdf: pdfMode !== "none",
      pdfMode,
      capabilitySource: "official",
      needsReauth: false,
    };
  }

  const replacedCredential =
    !!previous && previous.apiKey.trim() !== profile.apiKey.trim();

  let supportsPdf: boolean;
  let pdfMode: PdfSupportMode;
  const capabilitySource = profile.capabilitySource ?? previous?.capabilitySource;

  if (
    capabilitySource === "provider-catalog" ||
    capabilitySource === "public-catalog" ||
    capabilitySource === "heuristic"
  ) {
    pdfMode = profile.pdfMode ?? (profile.supportsPdf ? inferPdfModeForProtocol(profile.protocol, true) : "none");
    supportsPdf = pdfMode !== "none";
  } else {
    supportsPdf = modelSupportsPdf(profile.provider, profile.model);
    pdfMode = supportsPdf
      ? profile.pdfMode && profile.pdfMode !== "none"
        ? profile.pdfMode
        : inferPdfModeForProtocol(profile.protocol, true)
      : "none";
  }

  return {
    ...profile,
    name: profile.name.trim(),
    authMethod: profileAuthMethod(profile),
    supportsPdf,
    pdfMode,
    capabilitySource,
    generation: replacedCredential
      ? (previous?.generation ?? 0) + 1
      : (profile.generation ?? previous?.generation ?? 0),
    // A freshly stored credential is usable until it is rejected.
    needsReauth: replacedCredential
      ? false
      : (profile.needsReauth ?? previous?.needsReauth ?? false),
  };
}

export const createAIConfigStore = (storage?: PersistStorage<AISettingsData>) => {
  let inFlightOfficialFetch: Promise<void> | null = null;

  return create<AIConfigState>()(
    persist<AIConfigState, [], [], AISettingsData>(
      (set, get) => ({
        models: [],
        textModelId: null,
        pdfModelId: null,
        officialAI: EMPTY_OFFICIAL_AI,
        officialAILoaded: false,
        officialAILoading: false,
        userExplicitTextUnassigned: false,
        userExplicitPdfUnassigned: false,

        applyOfficialAIStatus: (status) =>
          set((state) => {
            const userModels = state.models.filter(
              (model) => model.provider !== OFFICIAL_AI_PROVIDER,
            );
            const officialProfiles = status.enabled
              ? status.models.map(toOfficialProfile)
              : [];
            const nextModels = [...officialProfiles, ...userModels];

            const isValidSelected = (id: string | null, task: "text" | "pdf") => {
              if (!id) return false;
              const match = nextModels.find((m) => m.id === id);
              if (!match || match.needsReauth || !isModelConfigured(match)) return false;
              return task === "text" || canModelParsePdf(match);
            };

            let nextTextModelId = state.textModelId;
            if (!isValidSelected(nextTextModelId, "text")) {
              nextTextModelId = null;
            }
            if (
              status.enabled &&
              !nextTextModelId &&
              !state.userExplicitTextUnassigned &&
              status.defaultTextModelId
            ) {
              nextTextModelId = status.defaultTextModelId;
            }

            let nextPdfModelId = state.pdfModelId;
            if (!isValidSelected(nextPdfModelId, "pdf")) {
              nextPdfModelId = null;
            }
            if (
              status.enabled &&
              !nextPdfModelId &&
              !state.userExplicitPdfUnassigned &&
              status.defaultPdfModelId
            ) {
              nextPdfModelId = status.defaultPdfModelId;
            }

            return {
              officialAI: status,
              officialAILoaded: true,
              officialAILoading: false,
              models: nextModels,
              textModelId: nextTextModelId,
              pdfModelId: nextPdfModelId,
            };
          }),

        loadOfficialAI: async (options) => {
          if (typeof window === "undefined") return;
          const state = get();
          if (!options?.force && state.officialAILoaded) return;
          if (inFlightOfficialFetch && !options?.force) return inFlightOfficialFetch;

          set({ officialAILoading: true });
          let task: Promise<void> | null = null;
          task = (async () => {
            try {
              const response = await fetch("/api/ai-official/status", {
                method: "GET",
                cache: "no-store",
              });
              if (!response.ok) {
                set({ officialAILoading: false });
                return;
              }
              const data = (await response.json()) as OfficialAIPublicStatus;
              get().applyOfficialAIStatus(
                data && typeof data.enabled === "boolean"
                  ? data
                  : EMPTY_OFFICIAL_AI,
              );
            } catch {
              set({ officialAILoading: false });
            } finally {
              if (inFlightOfficialFetch === task) {
                inFlightOfficialFetch = null;
              }
            }
          })();
          inFlightOfficialFetch = task;
          return task;
        },

        saveModel: (profile) =>
          set((state) => {
            const previous = state.models.find(
              (model) => model.id === profile.id,
            );
            const normalized = normalizeModelProfile(profile, previous);
            const exists = state.models.some(
              (model) => model.id === profile.id,
            );
            return {
              models: exists
                ? state.models.map((model) =>
                    model.id === profile.id ? normalized : model,
                  )
                : [...state.models, normalized],
              pdfModelId:
                state.pdfModelId === profile.id && !canModelParsePdf(normalized)
                  ? null
                  : state.pdfModelId,
            };
          }),

        deleteModel: (id) =>
          set((state) => {
            const target = state.models.find((model) => model.id === id);
            if (target?.provider === OFFICIAL_AI_PROVIDER) {
              return state;
            }
            return {
              models: state.models.filter((model) => model.id !== id),
              textModelId: state.textModelId === id ? null : state.textModelId,
              pdfModelId: state.pdfModelId === id ? null : state.pdfModelId,
            };
          }),

        assignModel: (task, id) =>
          set((state) => {
            const profile = state.models.find((model) => model.id === id);
            if (
              id !== null &&
              (!profile ||
                !isModelConfigured(profile) ||
                profile.needsReauth ||
                (task === "pdf" && !canModelParsePdf(profile)))
            )
              return state;
            return task === "pdf"
              ? {
                  pdfModelId: id,
                  userExplicitPdfUnassigned: id === null,
                }
              : {
                  textModelId: id,
                  userExplicitTextUnassigned: id === null,
                };
          }),

        /**
         * Terminal reauthentication. Only the exact account generation that
         * made the rejected request is marked, so a late failure can never
         * poison a credential the user just replaced.
         */
        markNeedsReauth: (provider, generation) =>
          set((state) => ({
            models: state.models.map((model) =>
              model.provider === provider &&
              (model.generation ?? 0) === generation
                ? { ...model, needsReauth: true }
                : model,
            ),
          })),

        isConfigured: () => {
          const task = getTaskModel(get(), "text");
          return !!task && !task.needsReauth && isModelConfigured(task);
        },
      }),
      {
        name: "ai-config-storage",
        version: 2,
        storage:
          storage ??
          createJSONStorage<AISettingsData>(() =>
            typeof localStorage !== "undefined" ? localStorage : NOOP_STORAGE,
          ),
        partialize: ({
          models,
          textModelId,
          pdfModelId,
          userExplicitTextUnassigned,
          userExplicitPdfUnassigned,
        }) => ({
          // Never persist server-managed official profiles into localStorage
          models: models.filter((model) => model.provider !== OFFICIAL_AI_PROVIDER),
          textModelId,
          pdfModelId,
          ...(userExplicitTextUnassigned ? { userExplicitTextUnassigned: true } : {}),
          ...(userExplicitPdfUnassigned ? { userExplicitPdfUnassigned: true } : {}),
        }),
        migrate: migrateAISettings,
        merge: (persisted, current) => {
          const migrated = migrateAISettings(persisted);
          return {
            ...current,
            userExplicitTextUnassigned: false,
            userExplicitPdfUnassigned: false,
            ...migrated,
          };
        },
      },
    ),
  );
};

export const useAIConfigStore = createAIConfigStore();
export { getModelPdfMode };

registerSessionResetListener(() => {
  // Clear BYOK API keys and model assignments on logout / session expiry / account switch
  // so another account signing in on the same shared browser cannot read prior credentials.
  useAIConfigStore.setState({
    models: [],
    textModelId: null,
    pdfModelId: null,
    userExplicitTextUnassigned: false,
    userExplicitPdfUnassigned: false,
    officialAILoaded: false,
    officialAILoading: false,
    officialAI: EMPTY_OFFICIAL_AI,
  });
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem("ai-config-storage");
    }
  } catch {
    // Ignore storage errors in private/restricted browsers
  }
});
