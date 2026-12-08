import { useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wifi,
  Info,
  SlidersHorizontal,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTranslations } from "@/i18n/compat/client";
import {
  AI_PROVIDERS,
  AI_PROVIDER_DEFINITIONS,
  BUILTIN_AI_MODELS,
  OFFICIAL_AI_PROVIDER,
  createBuiltinModelProfile,
  getModelPdfMode,
  isModelConfigured,
  modelSupportsPdf,
  type AIModelProfile,
  type AIProvider,
  type BuiltinAIModel,
  type ModelCapabilitySource,
  type PdfSupportMode,
} from "@/config/ai-models";
import { useOrcaConnectSession } from "@/hooks/useOrcaConnect";
import { ProviderKeyInput } from "./ProviderKeyInput";
import { useOrcaModels } from "@/hooks/useOrcaModels";
import { useAIConfigStore } from "@/store/useAIConfigStore";
import { cn } from "@/lib/utils";
import { ResumeImportError } from "@/lib/resume-import-schema";
import { upstreamErrorMessage } from "@/lib/upstream-error";
import { ModelAssignment } from "./ModelAssignment";
import { OrcaAuthPanel, OrcaConnectButton } from "./OrcaAuthPanel";
import { OrcaModelSelector } from "./OrcaModelSelector";
import { ProviderMark } from "./ProviderMark";
import { useModelTest } from "./useModelTest";

interface FetchedModel {
  id: string;
  name?: string;
  description?: string;
  contextLength?: number;
  supportsImages?: boolean;
  supportsPdf?: boolean;
  pdfMode?: PdfSupportMode;
  capabilitySource?: ModelCapabilitySource;
}

interface ModelCardProps {
  model: BuiltinAIModel;
  profile: AIModelProfile;
  textModelId: string | null;
  pdfModelId: string | null;
  onAssign?: (task: "text" | "pdf", id: string) => void;
  onDelete?: () => void;
  subtitle?: string;
}

function PdfCapabilityBadge({
  mode,
  t,
}: {
  mode: PdfSupportMode;
  t: (key: string) => string;
}) {
  if (mode === "none") return null;
  return (
    <Badge
      variant="outline"
      className={cn(
        "px-2 py-0 text-[10px] font-medium",
        mode === "native"
          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
          : "text-primary",
      )}
    >
      {mode === "native" ? t("pdfNativeTag") : t("pdfImageTag")}
    </Badge>
  );
}

function ModelCard({
  model,
  profile,
  textModelId,
  pdfModelId,
  onAssign,
  onDelete,
  subtitle,
}: ModelCardProps) {
  const t = useTranslations("dashboard.settings.ai.workspace");
  const tError = useTranslations("dashboard.settings.ai.workspace.connectionErrors");
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const test = useModelTest(profile);
  const assignedToText = profile.id === textModelId && !profile.needsReauth;
  const assignedToPdf = profile.id === pdfModelId && !profile.needsReauth;
  const pdfMode = getModelPdfMode(profile);

  const message = (() => {
    if (test.state.status === "idle") return null;
    if (test.state.status === "running") return t("detecting");
    if (test.state.status === "success") return t("connectionSuccess");
    if (test.state.error instanceof ResumeImportError && test.state.error.upstream) {
      return upstreamErrorMessage(test.state.error.upstream);
    }
    return test.state.error instanceof ResumeImportError
      ? tError(test.state.error.code as never)
      : t("connectionFailed");
  })();

  const sourceHint = (() => {
    if (subtitle) return subtitle;
    if (model.descriptionKey) return t(model.descriptionKey);
    if (profile.capabilitySource === "public-catalog") return t("customModelAdd.sourceCatalog");
    if (profile.capabilitySource === "provider-catalog") return t("customModelAdd.sourceProvider");
    if (profile.capabilitySource === "heuristic") return t("customModelAdd.sourceHeuristic");
    if (profile.capabilitySource === "unknown") return t("customModelAdd.sourceUnknown");
    return "";
  })();

  return (
    <>
      <article
        className={cn(
          "flex flex-col justify-between rounded-xl border p-4 transition-colors",
          assignedToText || assignedToPdf
            ? "border-foreground/20 bg-white/75 shadow-[0_1px_2px_rgba(28,28,24,0.03)] dark:bg-secondary/40"
            : "border-border/70 bg-background/35 hover:border-border",
        )}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 break-all font-sans text-sm font-semibold leading-5 text-foreground">
                {model.name}
              </h3>
              {model.recommended && (
                <Badge variant="secondary" className="px-2 py-0 text-[10px] font-normal">
                  {t("recommended")}
                </Badge>
              )}
            </div>
            {sourceHint && (
              <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
                {sourceHint}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Badge variant="secondary" className="px-2 py-0 text-[10px] font-normal">
              {t("textTag")}
            </Badge>
            <PdfCapabilityBadge mode={pdfMode} t={t} />
          </div>
        </div>

        <div className="mt-4 flex min-h-9 flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={
                !isModelConfigured(profile) || test.state.status === "running"
              }
              onClick={() => test.run()}
              className="h-8 gap-1.5 rounded-lg px-2.5 text-xs font-medium shadow-none"
            >
              {test.state.status === "running" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wifi className="h-3.5 w-3.5" />
              )}
              <span>{t("detectConnection")}</span>
            </Button>
            {onAssign && !assignedToText && isModelConfigured(profile) && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => onAssign("text", profile.id)}
                className="h-8 rounded-lg px-2.5 text-xs font-medium text-muted-foreground shadow-none hover:text-foreground"
              >
                {t("official.setAsText")}
              </Button>
            )}
            {onAssign && !assignedToPdf && pdfMode !== "none" && isModelConfigured(profile) && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => onAssign("pdf", profile.id)}
                className="h-8 rounded-lg px-2.5 text-xs font-medium text-muted-foreground shadow-none hover:text-foreground"
              >
                {t("official.setAsPdf")}
              </Button>
            )}
            {onDelete && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setShowDeleteDialog(true)}
                aria-label={t("deleteModel", { model: model.name })}
                className="h-8 gap-1.5 rounded-lg px-2.5 text-xs font-medium text-muted-foreground shadow-none hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{t("delete")}</span>
              </Button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {assignedToText && (
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {t("usedByText")}
              </span>
            )}
            {assignedToPdf && (
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {t("usedByPdf")}
              </span>
            )}
            {message && (
              <span
                role="status"
                className={cn(
                  "text-xs font-medium",
                  test.state.status === "success"
                    ? "text-emerald-600 dark:text-emerald-400"
                    : test.state.status === "error"
                      ? "text-destructive"
                      : "text-muted-foreground",
                )}
              >
                {message}
              </span>
            )}
          </div>
        </div>
      </article>
      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("deleteTitle", { name: model.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("deleteDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                onDelete?.();
                setShowDeleteDialog(false);
              }}
            >
              {t("delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export default function AISettingsPage() {
  const { provider: requestedProvider } = useSearch({ from: "/app/dashboard/ai" });
  const t = useTranslations("dashboard.settings.ai.workspace");
  const models = useAIConfigStore((state) => state.models);
  const textModelId = useAIConfigStore((state) => state.textModelId);
  const pdfModelId = useAIConfigStore((state) => state.pdfModelId);
  const officialAI = useAIConfigStore((state) => state.officialAI);
  const officialAILoaded = useAIConfigStore((state) => state.officialAILoaded);
  const loadOfficialAI = useAIConfigStore((state) => state.loadOfficialAI);
  const saveModel = useAIConfigStore((state) => state.saveModel);
  const assignModel = useAIConfigStore((state) => state.assignModel);
  const deleteModel = useAIConfigStore((state) => state.deleteModel);

  useEffect(() => {
    void loadOfficialAI();
  }, [loadOfficialAI]);

  const visibleProviders: AIProvider[] = officialAI.enabled
    ? [OFFICIAL_AI_PROVIDER, ...AI_PROVIDERS]
    : [...AI_PROVIDERS];

  const [provider, setProvider] = useState<AIProvider>(() => {
    if (requestedProvider && (requestedProvider !== OFFICIAL_AI_PROVIDER || officialAI.enabled)) {
      return requestedProvider;
    }
    const selected = models.find((model) => model.id === textModelId);
    if (selected?.provider && (selected.provider !== OFFICIAL_AI_PROVIDER || officialAI.enabled)) {
      return selected.provider;
    }
    if (officialAI.enabled) return OFFICIAL_AI_PROVIDER;
    return models[0]?.provider ?? "orcarouter";
  });

  const hasAutoSelectedOfficial = useRef(false);
  useEffect(() => {
    if (!officialAILoaded) return;
    if (!officialAI.enabled && provider === OFFICIAL_AI_PROVIDER) {
      setProvider(AI_PROVIDERS[0]);
      return;
    }
    if (
      officialAI.enabled &&
      !requestedProvider &&
      !hasAutoSelectedOfficial.current
    ) {
      const selected = models.find((model) => model.id === textModelId);
      const hasUserConfiguredKey = models.some(
        (m) => m.provider !== OFFICIAL_AI_PROVIDER && m.apiKey.trim(),
      );
      if (selected?.provider === OFFICIAL_AI_PROVIDER || !hasUserConfiguredKey) {
        setProvider(OFFICIAL_AI_PROVIDER);
      }
      hasAutoSelectedOfficial.current = true;
    }
  }, [officialAILoaded, officialAI.enabled, provider, requestedProvider, models, textModelId]);

  const [fetchedModels, setFetchedModels] = useState<FetchedModel[]>([]);
  const [fetchingOtherModels, setFetchingOtherModels] = useState(false);
  const [customModelInput, setCustomModelInput] = useState("");
  const [addingCustomModel, setAddingCustomModel] = useState(false);
  const orca = useOrcaModels(provider === "orcarouter");
  const orcaConnect = useOrcaConnectSession();
  useEffect(() => {
    if (provider !== "orcarouter") orcaConnect.reset();
  }, [provider, orcaConnect.reset]);
  const fetchingModels = provider === "orcarouter" ? orca.loading : fetchingOtherModels;
  const [modelListOpen, setModelListOpen] = useState(false);
  const customAddRevision = useRef(0);
  const customAddController = useRef<AbortController | null>(null);
  const modelFetchRevision = useRef(0);
  const modelFetchController = useRef<AbortController | null>(null);

  const getProviderKey = (item: AIProvider) =>
    models.find((model) => model.provider === item && model.apiKey.trim())
      ?.apiKey ??
    models.find((model) => model.provider === item)?.apiKey ??
    "";

  const getProviderBaseUrl = (item: AIProvider) => {
    const official = AI_PROVIDER_DEFINITIONS[item].baseUrl;
    return (
      models.find(
        (model) =>
          model.provider === item &&
          model.baseUrl.trim() &&
          model.baseUrl !== official,
      )?.baseUrl ??
      models.find((model) => model.provider === item && model.baseUrl.trim())
        ?.baseUrl ??
      official
    );
  };

  const syncProviderModels = (
    item: AIProvider,
    apiKey: string,
    baseUrl = getProviderBaseUrl(item),
  ) => {
    if (item === OFFICIAL_AI_PROVIDER) return;
    const catalog = BUILTIN_AI_MODELS[item];
    const providerModels = models.filter((model) => model.provider === item);

    for (const model of catalog) {
      const existing = providerModels.find(
        (profile) => profile.model === model.id,
      );
      saveModel(
        existing
          ? {
              ...existing,
              name: model.name,
              apiKey,
              baseUrl,
              protocol:
                model.protocol ?? AI_PROVIDER_DEFINITIONS[item].protocol,
              supportsPdf: model.supportsPdf,
              pdfMode: model.pdfMode,
              capabilitySource: "builtin",
            }
          : { ...createBuiltinModelProfile(item, model, apiKey), baseUrl },
      );
    }

    for (const profile of providerModels) {
      if (!catalog.some((model) => model.id === profile.model)) {
        saveModel({ ...profile, apiKey, baseUrl });
      }
    }
  };

  useEffect(() => {
    for (const item of AI_PROVIDERS) {
      if (item === "orcarouter") continue;
      const apiKey = getProviderKey(item);
      const baseUrl = getProviderBaseUrl(item);
      if (
        apiKey &&
        BUILTIN_AI_MODELS[item].some(
          (model) =>
            !models.some(
              (profile) =>
                profile.provider === item &&
                profile.model === model.id &&
                profile.baseUrl === baseUrl,
            ),
        )
      ) {
        syncProviderModels(item, apiKey, baseUrl);
      }
    }
  }, [models]);

  const providerKey = getProviderKey(provider);
  const providerDefinition = AI_PROVIDER_DEFINITIONS[provider];
  const providerBaseUrl =
    provider === "orcarouter" || provider === OFFICIAL_AI_PROVIDER
      ? providerDefinition.baseUrl
      : getProviderBaseUrl(provider);

  useEffect(() => {
    customAddRevision.current += 1;
    customAddController.current?.abort();
    customAddController.current = null;
    setAddingCustomModel(false);
    modelFetchRevision.current += 1;
    modelFetchController.current?.abort();
    modelFetchController.current = null;
    setFetchedModels([]);
    setModelListOpen(false);
    setFetchingOtherModels(false);
    setCustomModelInput("");

    return () => {
      modelFetchRevision.current += 1;
      modelFetchController.current?.abort();
      modelFetchController.current = null;
    };
  }, [provider, providerKey, providerBaseUrl]);

  const providerProfiles = BUILTIN_AI_MODELS[provider].map((model) => ({
    model,
    profile: {
      ...(models.find(
        (profile) =>
          profile.provider === provider && profile.model === model.id,
      ) ?? createBuiltinModelProfile(provider, model, providerKey)),
      apiKey: providerKey,
      baseUrl: providerBaseUrl,
    },
  }));

  const officialProfiles = models.filter(
    (profile) => profile.provider === OFFICIAL_AI_PROVIDER,
  );

  const customProfiles = models.filter(
    (profile) =>
      profile.provider === provider &&
      profile.provider !== OFFICIAL_AI_PROVIDER &&
      !BUILTIN_AI_MODELS[provider].some((model) => model.id === profile.model) &&
      !!profile.model.trim(),
  );

  const fetchProviderModels = async () => {
    if (provider === OFFICIAL_AI_PROVIDER) return;
    if (provider === "orcarouter") return orca.refresh();
    if (!providerKey.trim()) {
      toast.error(t("fetchModels.noKey"));
      return;
    }

    const requestProvider = provider;
    const requestKey = providerKey;
    const requestBaseUrl = providerBaseUrl;
    const requestRevision = ++modelFetchRevision.current;
    modelFetchController.current?.abort();
    const controller = new AbortController();
    modelFetchController.current = controller;
    setFetchingOtherModels(true);
    setFetchedModels([]);
    setModelListOpen(false);

    try {
      const response = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: requestProvider,
          apiKey: requestKey,
          baseUrl: requestBaseUrl,
          includeCapabilities: true,
        }),
        signal: controller.signal,
      });
      const data = (await response.json().catch(() => null)) as {
        models?: FetchedModel[];
        code?: string;
      } | null;
      if (requestRevision !== modelFetchRevision.current) return;
      if (!response.ok || !Array.isArray(data?.models)) {
        toast.error(
          data?.code && typeof t.raw(`fetchModels.errors.${data.code}`) === "string"
            ? t(`fetchModels.errors.${data.code}`)
            : t("fetchModels.failed"),
        );
        return;
      }
      setFetchedModels(data.models);
      setModelListOpen(true);
      if (data.models.length) {
        toast.success(t("fetchModels.success"));
      } else {
        toast.info(t("fetchModels.empty"));
      }
    } catch (error) {
      if (requestRevision !== modelFetchRevision.current) return;
      if (error instanceof Error && error.name === "AbortError") return;
      toast.error(t("fetchModels.failed"));
    } finally {
      if (requestRevision === modelFetchRevision.current) {
        modelFetchController.current = null;
        setFetchingOtherModels(false);
      }
    }
  };

  const announceCustomModelAdded = (modelId: string, pdfMode: PdfSupportMode) => {
    if (pdfMode === "native") {
      toast.success(t("customModelAdd.addedNative", { model: modelId }));
    } else if (pdfMode === "image") {
      toast.success(t("customModelAdd.addedImage", { model: modelId }));
    } else {
      toast.success(t("customModelAdd.addedTextOnly", { model: modelId }));
    }
  };

  const addCustomModel = async (item: FetchedModel | string) => {
    if (provider === OFFICIAL_AI_PROVIDER) return;
    const modelId = (typeof item === "string" ? item : item.id).trim();
    if (!modelId) {
      toast.error(t("customModelAdd.needModel"));
      return;
    }

    const alreadyExists =
      BUILTIN_AI_MODELS[provider].some((m) => m.id === modelId) ||
      models.some((p) => p.provider === provider && p.model === modelId);
    if (alreadyExists) {
      toast.info(t("customModelAdd.exists"));
      return;
    }

    const protocol = AI_PROVIDER_DEFINITIONS[provider].protocol;
    let supportsPdf: boolean;
    let pdfMode: PdfSupportMode;
    let capabilitySource: ModelCapabilitySource;
    customAddController.current?.abort();
    const addController = new AbortController();
    customAddController.current = addController;
    const addRevision = ++customAddRevision.current;

    if (typeof item !== "string" && item.pdfMode && item.capabilitySource) {
      pdfMode = item.pdfMode;
      supportsPdf = pdfMode !== "none";
      capabilitySource = item.capabilitySource;
    } else {
      setAddingCustomModel(true);
      try {
        const response = await fetch("/api/model-capabilities", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          signal: addController.signal,
          body: JSON.stringify({ provider, protocol, model: modelId }),
        });
        if (response.ok) {
          const data = (await response.json()) as {
            supportsPdf: boolean;
            pdfMode: PdfSupportMode;
            source: ModelCapabilitySource;
          };
          pdfMode = data.pdfMode;
          supportsPdf = data.supportsPdf;
          capabilitySource = data.source;
        } else {
          supportsPdf = modelSupportsPdf(provider, modelId);
          pdfMode = supportsPdf ? "image" : "none";
          capabilitySource = supportsPdf ? "heuristic" : "unknown";
        }
      } catch {
        supportsPdf = modelSupportsPdf(provider, modelId);
        pdfMode = supportsPdf ? "image" : "none";
        capabilitySource = supportsPdf ? "heuristic" : "unknown";
      } finally {
        if (addRevision === customAddRevision.current) setAddingCustomModel(false);
      }
      // Provider/key changed or a newer add started while detecting: discard
      if (addRevision !== customAddRevision.current || addController.signal.aborted) return;
    }

    saveModel({
      id: `custom:${provider}:${modelId}`,
      provider,
      name: "",
      apiKey: providerKey,
      model: modelId,
      baseUrl: providerBaseUrl,
      protocol,
      supportsPdf,
      pdfMode,
      capabilitySource,
    });
    setCustomModelInput("");
    announceCustomModelAdded(modelId, pdfMode);
  };

  const handleManualAddCustomModel = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!providerKey.trim()) {
      toast.error(t("customModelAdd.needKey"));
      return;
    }
    await addCustomModel(customModelInput);
  };

  const configuredCount = visibleProviders.filter((item) =>
    item === OFFICIAL_AI_PROVIDER ? officialAI.enabled : Boolean(getProviderKey(item).trim()),
  ).length;

  return (
    <div className="mx-auto w-full max-w-[1600px] px-3.5 py-5 sm:px-6 sm:py-8 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
      <header className="mb-5 sm:mb-8">
        <div className="flex min-h-[44px] sm:min-h-[50px] flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
            {t("title")}
          </h1>
          <div className="inline-flex items-center gap-2 rounded-full border border-border/70 bg-white/60 px-3 py-1.5 text-xs text-muted-foreground dark:bg-secondary/50">
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                configuredCount > 0 ? "bg-emerald-500" : "bg-muted-foreground/40",
              )}
            />
            <span>
              {configuredCount > 0
                ? t("configuredProviders", {
                    count: configuredCount,
                    total: visibleProviders.length,
                  })
                : t("noConfiguredProviders")}
            </span>
          </div>
        </div>
      </header>

      {/* Model Assignment Section */}
      <ModelAssignment
        models={models}
        textModelId={textModelId}
        pdfModelId={pdfModelId}
        onAssign={(task, id) => {
          assignModel(task, id);
          toast.success(t("assignmentSaved"));
        }}
      />

      {/* Provider configuration */}
      <section className="mt-6 overflow-hidden rounded-2xl border border-border/80 bg-white/90 shadow-[0_1px_2px_rgba(28,28,24,0.025),0_8px_24px_rgba(28,28,24,0.025)] dark:bg-card">
        <div className="grid min-h-[560px] grid-cols-1 md:grid-cols-[230px_minmax(0,1fr)] lg:grid-cols-[270px_minmax(0,1fr)]">
          {/* Left Sidebar: Providers Navigation */}
          <aside className="min-w-0 border-b border-border/60 bg-background/80 p-3 md:border-b-0 md:border-r md:p-4">
            <div className="flex gap-1 overflow-x-auto md:block md:space-y-1">
              {visibleProviders.map((item) => {
                const isOfficial = item === OFFICIAL_AI_PROVIDER;
                const configured = isOfficial
                  ? officialAI.enabled
                  : !!getProviderKey(item).trim();
                const active = item === provider;

                return (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setProvider(item);
                      setFetchedModels([]);
                      setModelListOpen(false);
                    }}
                    className={cn(
                      "group relative flex w-40 sm:w-44 shrink-0 items-center gap-2.5 sm:gap-3 rounded-xl px-3 py-2.5 sm:py-3 text-left transition-[background-color,border-color,box-shadow,transform] duration-150 active:scale-[0.985] motion-reduce:transform-none motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30 focus-visible:ring-offset-2 md:w-full",
                      active
                        ? "border border-border/70 bg-white text-foreground shadow-[0_1px_2px_rgba(28,28,24,0.04),0_3px_8px_rgba(28,28,24,0.035)] dark:bg-secondary"
                        : "border border-transparent text-foreground/75 hover:bg-secondary/50 hover:text-foreground",
                    )}
                  >
                    <ProviderMark provider={item} compact />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-1.5">
                        <span
                          className={cn(
                            "truncate text-sm",
                            active ? "font-semibold" : "font-medium",
                          )}
                        >
                          {t(`providers.${item}`)}
                        </span>
                        {isOfficial ? (
                          <span className="shrink-0 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                            {t("official.badge")}
                          </span>
                        ) : active ? (
                          <Check className="h-3.5 w-3.5 text-primary shrink-0" />
                        ) : null}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5">
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full transition-all",
                            configured
                              ? "bg-emerald-500"
                              : "bg-muted-foreground/30",
                          )}
                        />
                        <span className="text-[11px] text-muted-foreground">
                          {isOfficial
                            ? t("official.ready")
                            : configured
                              ? t("configured")
                              : t("incomplete")}
                        </span>
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right Workspace */}
          <div className="min-w-0 p-4 sm:p-6 md:p-8">
            {/* Header of Active Provider */}
            <div
              data-testid="provider-header"
              className="flex flex-wrap items-center justify-between gap-4 border-b border-border/60 pb-6"
            >
              <div className="flex items-center gap-3.5">
                <ProviderMark provider={provider} />
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-sans text-xl font-semibold tracking-tight text-foreground">
                      {provider === OFFICIAL_AI_PROVIDER
                        ? officialAI.displayName || t("providers.official")
                        : t(`providers.${provider}`)}
                    </h2>
                    {provider === OFFICIAL_AI_PROVIDER && (
                      <Badge className="bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-400 border-emerald-500/20">
                        {t("official.badge")}
                      </Badge>
                    )}
                  </div>
                </div>
              </div>

              {provider !== OFFICIAL_AI_PROVIDER && (
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={providerDefinition.keyUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-white/70 px-3 text-xs font-medium text-foreground/80 transition-colors hover:border-foreground/20 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:bg-secondary/50"
                  >
                    <span>{t("getKey")}</span>
                    <ExternalLink aria-hidden="true" className="h-3 w-3" />
                  </a>
                  {provider === "orcarouter" && (
                    <OrcaConnectButton profile={orca.credential} connect={orcaConnect} />
                  )}
                </div>
              )}
            </div>

            {provider === OFFICIAL_AI_PROVIDER ? (
              <div className="mt-6 space-y-6">
                <div className="flex items-start gap-3 rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-4 text-sm text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/25 dark:text-emerald-200">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <div className="space-y-1">
                    {officialAI.description && (
                      <p className="font-medium leading-relaxed">
                        {officialAI.description}
                      </p>
                    )}
                    <p className="text-xs text-emerald-800/80 dark:text-emerald-300/80 leading-relaxed">
                      {t("official.managedHint")}
                    </p>
                  </div>
                </div>

                <div>
                  <div className="mb-4 flex items-center gap-2">
                    <h3 className="font-sans text-sm font-semibold tracking-tight text-foreground">
                      {t("availableModels")}
                    </h3>
                    <span className="rounded-md bg-secondary/60 px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                      {t("modelCount", { count: officialProfiles.length })}
                    </span>
                  </div>
                  <div className="grid gap-4 xl:grid-cols-2">
                    {officialProfiles.map((profile) => {
                      const pub = officialAI.models.find((m) => m.id === profile.id);
                      return (
                        <ModelCard
                          key={profile.id}
                          model={{
                            id: profile.id,
                            name: profile.name,
                            descriptionKey: "",
                            supportsPdf: profile.supportsPdf,
                            pdfMode: profile.pdfMode,
                            recommended: pub?.recommended,
                          }}
                          subtitle={t("official.ready")}
                          profile={profile}
                          textModelId={textModelId}
                          pdfModelId={pdfModelId}
                          onAssign={(task, id) => {
                            assignModel(task, id);
                            toast.success(t("assignmentSaved"));
                          }}
                        />
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : (
              <>
                {/* API Key Input Section */}
                <div className="mt-6 space-y-3">
                  {provider === "orcarouter" ? (
                    <OrcaAuthPanel
                      profile={orca.credential}
                      onKeyChange={orca.setApiKey}
                      connect={orcaConnect}
                      onClearKey={orca.clearCredential}
                    />
                  ) : (
                    <ProviderKeyInput
                      key={provider}
                      id="provider-key"
                      value={providerKey}
                      onChange={(value) => syncProviderModels(provider, value)}
                    />
                  )}

                  {/* OpenAI Compatible Service Endpoint */}
                  {provider === "openai" && (
                    <details className="group rounded-lg border border-border/60 bg-background/50 p-3.5">
                      <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground flex items-center gap-2 list-none">
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                        <span>
                          {providerBaseUrl === providerDefinition.baseUrl
                            ? t("compatibleService")
                            : t("customEndpointActive")}
                        </span>
                        <ChevronDown className="ml-auto h-3.5 w-3.5 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
                      </summary>
                      <div className="mt-3 space-y-2 border-t border-border/40 pt-3">
                        <Label htmlFor="provider-endpoint" className="text-xs text-foreground">
                          {t("apiEndpoint")}
                        </Label>
                        <Input
                          id="provider-endpoint"
                          value={providerBaseUrl}
                          onChange={(event) =>
                            syncProviderModels(
                              provider,
                              providerKey,
                              event.target.value,
                            )
                          }
                          placeholder="https://api.openai.com/v1"
                          className="h-10 rounded-lg border-border/80 bg-background/70 font-mono text-xs shadow-[inset_0_1px_2px_rgba(28,28,24,0.03)] transition-[background-color,border-color,box-shadow] duration-150 hover:border-foreground/25 focus-visible:border-foreground/30 focus-visible:bg-background focus-visible:ring-2 focus-visible:ring-foreground/10 focus-visible:ring-offset-0 motion-reduce:transition-none"
                        />
                      </div>
                    </details>
                  )}

                  {/* Manual Custom Model Input with Auto Capability Detection */}
                  {provider !== "orcarouter" && (
                    <form
                      onSubmit={handleManualAddCustomModel}
                      className="rounded-lg border border-border/60 bg-background/40 p-3.5"
                    >
                      <Label
                        htmlFor="custom-model-id"
                        className="mb-2 block text-xs font-medium text-foreground"
                      >
                        {t("customModelAdd.title")}
                      </Label>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <Input
                          id="custom-model-id"
                          value={customModelInput}
                          onChange={(e) => setCustomModelInput(e.target.value)}
                          placeholder={t("customModelAdd.placeholder")}
                          className="h-9 flex-1 rounded-lg border-border/80 bg-background font-mono text-xs"
                        />
                        <Button
                          type="submit"
                          size="sm"
                          variant="outline"
                          disabled={addingCustomModel || !customModelInput.trim()}
                          className="h-9 shrink-0 gap-1.5 rounded-lg px-3 text-xs font-medium"
                        >
                          {addingCustomModel ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Plus className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {addingCustomModel
                              ? t("customModelAdd.detecting")
                              : t("customModelAdd.button")}
                          </span>
                        </Button>
                      </div>
                    </form>
                  )}
                </div>

                {/* Built-in & Custom Models Grid */}
                <div className="mt-8" data-testid="orca-model-grid">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h3 className="font-sans text-sm font-semibold tracking-tight text-foreground">
                        {t("availableModels")}
                      </h3>
                      <span
                        data-testid="orca-model-count"
                        className="rounded-md bg-secondary/60 px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground"
                      >
                        {provider === "orcarouter" && orca.status !== "ready"
                          ? t(`orca.catalogStatus.${orca.status}`)
                          : t("modelCount", {
                              count:
                                provider === "orcarouter"
                                  ? orca.catalogCount
                                  : providerProfiles.length + customProfiles.length,
                            })}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        data-testid="orca-refresh-models"
                        onClick={fetchProviderModels}
                        disabled={
                          fetchingModels ||
                          (provider === "orcarouter" &&
                            (!orca.credential.apiKey.trim() || orca.credential.needsReauth))
                        }
                        className="flex h-9 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {fetchingModels ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        {t(
                          fetchingModels
                            ? "fetchModels.loading"
                            : provider === "orcarouter" && orca.status === "error"
                              ? "fetchModels.retry"
                              : "fetchModels.button",
                        )}
                      </button>
                    </div>
                  </div>

                  {provider === "orcarouter" && orca.status === "idle" && !orca.loading && (
                    <div className="mb-4 flex min-h-[72px] items-center gap-3 rounded-xl border border-border/70 bg-background/30 px-4 py-4 text-xs leading-5 text-muted-foreground">
                      <Info aria-hidden="true" className="h-4 w-4 shrink-0" />
                      <p>
                        {t(
                          orca.credential.apiKey.trim()
                            ? "orca.catalogIdle"
                            : "orca.catalogConnectHint",
                        )}
                      </p>
                    </div>
                  )}

                  {provider !== "orcarouter" && fetchedModels.length > 0 && (
                    <div className="mb-4 overflow-hidden rounded-xl border border-border/70 bg-background/60">
                      <button
                        type="button"
                        onClick={() => setModelListOpen(!modelListOpen)}
                        aria-expanded={modelListOpen}
                        className="flex w-full cursor-pointer items-center gap-2 border-b border-border/60 bg-secondary/40 px-3.5 py-2.5 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <ChevronDown
                          className={cn(
                            "h-3.5 w-3.5 shrink-0 transition-transform duration-200",
                            modelListOpen ? "" : "-rotate-90",
                          )}
                        />
                        <span>{t("fetchModels.listTitle")}</span>
                        <span className="ml-auto font-normal text-[10px]">
                          {fetchedModels.length}
                        </span>
                      </button>
                      {modelListOpen && (
                        <div className="max-h-72 overflow-y-auto">
                          {fetchedModels.map((item) => {
                            const isBuiltin = BUILTIN_AI_MODELS[provider].some(
                              (model) => model.id === item.id,
                            );
                            const isAdded = models.some(
                              (profile) =>
                                profile.provider === provider &&
                                profile.model === item.id,
                            );
                            return (
                              <div
                                key={item.id}
                                className="flex items-center justify-between gap-3 border-b border-border/40 px-3.5 py-2 last:border-b-0"
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <span className="truncate font-mono text-xs text-foreground">
                                    {item.id}
                                  </span>
                                  {item.pdfMode && item.pdfMode !== "none" && (
                                    <PdfCapabilityBadge mode={item.pdfMode} t={t} />
                                  )}
                                  {item.description && (
                                    <span className="truncate text-xs text-muted-foreground">
                                      {item.description}
                                    </span>
                                  )}
                                </div>
                                {isBuiltin || isAdded ? (
                                  <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                                    <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                                    {t("fetchModels.added")}
                                  </span>
                                ) : (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => void addCustomModel(item)}
                                    aria-label={t("fetchModels.addModel", {
                                      model: item.id,
                                    })}
                                    className="h-7 rounded-lg px-2 text-xs font-medium"
                                  >
                                    {t("fetchModels.add")}
                                  </Button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {provider === "orcarouter" && (orca.status !== "idle" || orca.loading) && (
                    <OrcaModelSelector
                      models={orca.options}
                      totalCount={orca.catalogCount}
                      status={orca.status}
                      selectedId={orca.selectedId}
                      onSelect={orca.selectModel}
                      query={orca.query}
                      onQueryChange={orca.setQuery}
                      loading={fetchingModels}
                    />
                  )}

                  <div className="grid gap-4 xl:grid-cols-2">
                    {providerProfiles.map(({ model, profile }) => (
                      <ModelCard
                        key={model.id}
                        model={model}
                        profile={profile}
                        textModelId={textModelId}
                        pdfModelId={pdfModelId}
                      />
                    ))}
                    {customProfiles.map((profile) => (
                      <ModelCard
                        key={profile.id}
                        model={{
                          id: profile.model,
                          name: profile.model,
                          descriptionKey: "",
                          supportsPdf: profile.supportsPdf,
                          pdfMode: profile.pdfMode,
                        }}
                        profile={profile}
                        textModelId={textModelId}
                        pdfModelId={pdfModelId}
                        onDelete={() => deleteModel(profile.id)}
                      />
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
