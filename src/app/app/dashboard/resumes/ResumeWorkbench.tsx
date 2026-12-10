import React, { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useTranslations, useLocale } from "@/i18n/compat/client";
import { useRouter } from "@/lib/navigation";
import { AlertTriangle, Cloud, HardDriveUpload, Loader2, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardTitle,
} from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { cn } from "@/lib/utils";
import { useShallow } from "zustand/react/shallow";
import { useResumeStore } from "@/store/useResumeStore";
import {
    clearLegacyLocalResumes,
    dismissLegacyMigration,
    isLegacyMigrationDismissed,
    migrateLegacyResumesToCloud,
    readLegacyLocalResumes,
} from "@/store/legacyResumeMigration";
import type { ResumeData } from "@/types/resume";
import { useAIConfigStore } from "@/store/useAIConfigStore";
import { useAuthStore } from "@/store/useAuthStore";
import { DEFAULT_TEMPLATES } from "@/config";
import { CreateResumeModal } from "./CreateResumeModal";
import { ImportResumeDialog } from "./ImportResumeDialog";
import { ResumeCardItem } from "./ResumeCardItem";
import { AnimatedImportButton } from "./AnimatedImportButton";
import {
    createResumeFromAIResult,
    toStringArray
} from "./utils";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

import { MAX_PDF_IMPORT_PAGES, MAX_PDF_FILE_BYTES, MAX_PDF_REQUEST_BYTES, isPdfImportConfigured } from "@/config/pdf-import";
import { getModelPdfMode, getTaskModel, isModelConfigured, modelDisplayName, toAIConnection } from "@/config/ai-models";
import {
    buildNativePdfRequestBody,
    normalizePdfDataUrl,
    pdfImportErrorMessage,
    requestImageImport,
    requestNativePdfImport,
    requestPdfImport,
} from "@/lib/pdf-import-client";
import {
    computeTargetImageDimensions,
    isPdfMagicBytes,
    isPdfWorkerLoadError,
    MAX_IMAGE_IMPORT_COUNT,
    validateImageFileHeader,
    withCacheBustParam,
} from "@/lib/image-import";
import { ResumeImportError, validateResume, type ImportedResumeContent } from "@/lib/resume-import-schema";
import { ResumeImportPreview } from "./ResumeImportPreview";
import { MarkdownImportDialog } from "./MarkdownImportDialog";
const PDF_IMAGE_QUALITY = 0.82;
const PDF_MAX_IMAGE_WIDTH = 1600;
const IMAGE_REENCODE_THRESHOLD_BYTES = 2.5 * 1024 * 1024;
type PendingImport = { content: ImportedResumeContent; fileName: string; source: "pdf" | "markdown" | "image"; warnings: string[] };

export const ResumeWorkbench = () => {
    const t = useTranslations();
    const locale = useLocale();
    const {
        resumes,
        isLoading,
        isLoaded,
        setActiveResume,
        addResume,
        deleteResume,
        createResume,
        loadResumes,
        syncError,
    } = useResumeStore(
        useShallow((state) => ({
            resumes: state.resumes,
            isLoading: state.isLoading,
            isLoaded: state.isLoaded,
            setActiveResume: state.setActiveResume,
            addResume: state.addResume,
            deleteResume: state.deleteResume,
            createResume: state.createResume,
            loadResumes: state.loadResumes,
            syncError: state.syncError,
        }))
    );
    const userId = useAuthStore((state) => state.user?.id);
    const aiConfig = useAIConfigStore();
    const pdfConnection = getTaskModel(aiConfig, "pdf");
    const textConnection = getTaskModel(aiConfig, "text");
    const markdownConnection = isModelConfigured(textConnection) ? textConnection : pdfConnection;
    const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
    const [isMarkdownDialogOpen, setIsMarkdownDialogOpen] = useState(false);
    const [markdownDraftKey, setMarkdownDraftKey] = useState(0);
    const router = useRouter();
    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const [isImportDialogOpen, setIsImportDialogOpen] = useState(false);
    const [isImporting, setIsImporting] = useState(false);
    const [legacyResumes, setLegacyResumes] = useState<ResumeData[]>([]);
    const [isMigratingLegacy, setIsMigratingLegacy] = useState(false);
    const jsonFileInputRef = useRef<HTMLInputElement>(null);
    const pdfFileInputRef = useRef<HTMLInputElement>(null);
    const imageFileInputRef = useRef<HTMLInputElement>(null);
    const importAbortRef = useRef<AbortController | null>(null);

    useEffect(() => {
        if (!isLoaded || !userId) {
            setLegacyResumes([]);
            return;
        }
        if (isLegacyMigrationDismissed(userId)) {
            setLegacyResumes([]);
            return;
        }
        const existingIds = new Set(Object.keys(resumes));
        const localCandidates = readLegacyLocalResumes().filter(
            (item) => !existingIds.has(item.id)
        );
        setLegacyResumes(localCandidates);
    }, [isLoaded, userId, resumes]);

    const handleMigrateLegacyResumes = async () => {
        if (!userId || isMigratingLegacy || legacyResumes.length === 0) return;
        setIsMigratingLegacy(true);
        try {
            const existingIds = new Set(Object.keys(useResumeStore.getState().resumes));
            const result = await migrateLegacyResumesToCloud({
                resumes: legacyResumes,
                existingCloudIds: existingIds,
                uploadResume: async (resume) => {
                    const response = await fetch("/api/resumes", {
                        method: "POST",
                        credentials: "include",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(resume),
                    });
                    if (!response.ok) {
                        const err = (await response.json().catch(() => null)) as { error?: string } | null;
                        return { ok: false, error: err?.error || `HTTP ${response.status}` };
                    }
                    const payload = (await response.json()) as { resume?: ResumeData };
                    return { ok: true, resume: payload.resume ?? resume };
                },
                onClearLegacy: () => {
                    clearLegacyLocalResumes();
                    dismissLegacyMigration(userId);
                },
            });

            if (result.imported.length > 0) {
                await loadResumes(userId, { force: true });
            }

            if (result.failed.length === 0) {
                setLegacyResumes([]);
                toast.success(
                    t("dashboard.resumes.legacyMigration.successToast", {
                        count: result.imported.length,
                    })
                );
            } else {
                const failedIds = new Set(result.failed.map((f) => f.id));
                setLegacyResumes((prev) => prev.filter((item) => failedIds.has(item.id)));
                toast.error(
                    t("dashboard.resumes.legacyMigration.partialFailureToast", {
                        imported: result.imported.length,
                        failed: result.failed.length,
                    })
                );
            }
        } finally {
            setIsMigratingLegacy(false);
        }
    };

    const handleDismissLegacyMigration = () => {
        if (userId) {
            dismissLegacyMigration(userId);
        }
        setLegacyResumes([]);
    };

    useEffect(() => {
        return () => {
            importAbortRef.current?.abort();
            importAbortRef.current = null;
        };
    }, []);

    const handleCancelImport = () => {
        importAbortRef.current?.abort();
        importAbortRef.current = null;
    };

    const handleCreateFromModal = (templateId: string | null) => {
        const isBlank = !templateId;
        const newId = createResume(templateId, isBlank);

        if (templateId) {
            const template = DEFAULT_TEMPLATES.find((t) => t.id === templateId);
            if (template) {
                const { resumes, updateResume } = useResumeStore.getState();
                const resume = resumes[newId];
                if (resume) {
                    updateResume(newId, {
                        globalSettings: {
                            ...resume.globalSettings,
                            themeColor: template.colorScheme.primary,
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
            }
        }

        setIsCreateModalOpen(false);
        setActiveResume(newId);
        router.push({ to: "/app/workbench/$id", params: { id: newId } });
    };

    const duplicateResume = async (resume: any) => {
        const { generateUUID } = await import("@/utils/uuid");
        const now = new Date().toISOString();
        
        const { id, ...rest } = resume;
        const newResume = {
            ...rest,
            id: generateUUID(),
            title: `${resume.title || t("dashboard.resumes.untitled")} - ${t("common.copy")}`,
            createdAt: now,
            updatedAt: now,
        };
        
        const resumeId = addResume(newResume);
        toast.success(t("previewDock.copyResume.success"));
    };

    const importResumeFromJson = async (file: File) => {
        const content = await file.text();
        const config = JSON.parse(content);
        if (!config || typeof config !== "object" || Array.isArray(config)) {
            throw new Error("Invalid JSON resume format");
        }
        const now = new Date().toISOString();
        const { generateUUID } = await import("@/utils/uuid");
        const { initialResumeState } = await import("@/config/initialResumeData");

        const newResume = {
            ...initialResumeState,
            ...config,
            id: generateUUID(),
            createdAt: now,
            updatedAt: now,
        };
        const resumeId = addResume(newResume);
        setActiveResume(resumeId);
        setIsImportDialogOpen(false);
        toast.success(t("dashboard.resumes.importSuccess"));
        router.push({ to: "/app/workbench/$id", params: { id: resumeId } });
    };

    const extractImagesFromPdf = async (file: File) => {
        if (file.size <= 0) throw new ResumeImportError("invalidPdf");
        if (file.size > MAX_PDF_FILE_BYTES) throw new ResumeImportError("fileTooLarge");
        const headerBytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
        if (!isPdfMagicBytes(headerBytes)) throw new ResumeImportError("invalidPdf");

        const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc = withCacheBustParam(pdfWorkerUrl, "2");
        const loadingTask = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
        // Password-protected files must fail instead of waiting for an absent password UI.
        loadingTask.onPassword = () => { void loadingTask.destroy(); };
        try {
            const pdf = await loadingTask.promise;
            if (pdf.numPages > MAX_PDF_IMPORT_PAGES) throw new ResumeImportError("tooManyPages");
            const images: string[] = [];
            let imageBytes = 0;
            for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
                const page = await pdf.getPage(pageNumber);
                const base = page.getViewport({ scale: 2 });
                const scale = Math.min(1, PDF_MAX_IMAGE_WIDTH / base.width, 3000 / base.height);
                const viewport = page.getViewport({ scale: 2 * scale });
                const canvas = document.createElement("canvas");
                try {
                    const context = canvas.getContext("2d", { alpha: false });
                    if (!context) throw new ResumeImportError("invalidPdf");
                    canvas.width = Math.max(1, Math.floor(viewport.width));
                    canvas.height = Math.max(1, Math.floor(viewport.height));
                    await page.render({ canvas, canvasContext: context, viewport }).promise;
                    const image = canvas.toDataURL("image/jpeg", PDF_IMAGE_QUALITY);
                    imageBytes += image.length;
                    if (imageBytes > MAX_PDF_REQUEST_BYTES) throw new ResumeImportError("requestTooLarge");
                    images.push(image);
                } finally {
                    canvas.width = 0;
                    canvas.height = 0;
                    page.cleanup();
                }
            }
            return images;
        } catch (error) {
            if (error instanceof ResumeImportError) throw error;
            console.error("Import PDF error:", error);
            if (isPdfWorkerLoadError(error)) {
                throw new ResumeImportError("pdfWorkerError", 500);
            }
            throw new ResumeImportError("invalidPdf");
        } finally { await loadingTask.destroy(); }
    };

    const readFileAsDataUrl = (file: File, fallbackCode: "invalidPdf" | "invalidImage") =>
        new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                if (typeof reader.result === "string") {
                    resolve(reader.result);
                } else {
                    reject(new ResumeImportError(fallbackCode));
                }
            };
            reader.onerror = () => reject(new ResumeImportError(fallbackCode));
            reader.readAsDataURL(file);
        });

    const readPdfAsDataUrl = async (file: File) =>
        normalizePdfDataUrl(await readFileAsDataUrl(file, "invalidPdf"));

    const decodeImageElement = (file: File) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
            const objectUrl = URL.createObjectURL(file);
            const img = new Image();
            img.onload = () => {
                URL.revokeObjectURL(objectUrl);
                resolve(img);
            };
            img.onerror = () => {
                URL.revokeObjectURL(objectUrl);
                reject(new ResumeImportError("invalidImage", 400));
            };
            img.src = objectUrl;
        });

    const prepareImageForImport = async (file: File) => {
        const headerBytes = new Uint8Array(await file.slice(0, 64).arrayBuffer());
        const detectedMime = validateImageFileHeader(
            { name: file.name, type: file.type, size: file.size },
            headerBytes
        );
        const img = await decodeImageElement(file);
        const { width, height, needsResize } = computeTargetImageDimensions(
            img.naturalWidth,
            img.naturalHeight
        );

        if (needsResize || file.size > IMAGE_REENCODE_THRESHOLD_BYTES) {
            const canvas = document.createElement("canvas");
            try {
                canvas.width = width;
                canvas.height = height;
                const context = canvas.getContext("2d", { alpha: false });
                if (!context) throw new ResumeImportError("invalidImage", 400);
                context.fillStyle = "#ffffff";
                context.fillRect(0, 0, width, height);
                context.drawImage(img, 0, 0, width, height);
                return canvas.toDataURL("image/jpeg", 0.88);
            } finally {
                canvas.width = 0;
                canvas.height = 0;
            }
        }

        const rawDataUrl = await readFileAsDataUrl(file, "invalidImage");
        const commaIndex = rawDataUrl.indexOf(",");
        if (commaIndex < 0) throw new ResumeImportError("invalidImage", 400);
        return `data:${detectedMime};base64,${rawDataUrl.slice(commaIndex + 1)}`;
    };

    const importResumeFromImages = async (files: File[], signal: AbortSignal) => {
        if (!isPdfImportConfigured(pdfConnection) || !pdfConnection) {
            toast.error(t("dashboard.resumes.importDialog.configRequired"));
            router.push("/app/dashboard/ai");
            return;
        }
        if (files.length === 0) throw new ResumeImportError("emptyImage", 400);
        if (files.length > MAX_IMAGE_IMPORT_COUNT) {
            throw new ResumeImportError("tooManyImages", 400);
        }

        // Process at most 2 images concurrently with early size stop to prevent mobile Safari canvas OOM.
        const images: string[] = [];
        let totalSize = 0;
        const CONCURRENCY = 2;
        for (let i = 0; i < files.length; i += CONCURRENCY) {
            if (signal.aborted) throw new ResumeImportError("cancelled");
            const batch = files.slice(i, i + CONCURRENCY);
            const batchResults = await Promise.all(batch.map((file) => prepareImageForImport(file)));
            for (const dataUrl of batchResults) {
                totalSize += dataUrl.length;
                if (totalSize > MAX_PDF_REQUEST_BYTES) {
                    throw new ResumeImportError("imageRequestTooLarge", 413);
                }
                images.push(dataUrl);
            }
        }

        if (signal.aborted) throw new ResumeImportError("cancelled");
        const connection = toAIConnection(pdfConnection);
        const data = await requestImageImport(connection, images, signal);
        if (!data.resume) throw new ResumeImportError("invalidOutput");
        const nameWithoutExt = files[0].name.replace(/\.[^.]+$/, "").trim();
        const parsed = validateResume(data.resume);
        setPendingImport({
            content: parsed.resume,
            fileName: nameWithoutExt,
            source: "image",
            warnings: parsed.warnings,
        });
        setIsImportDialogOpen(false);
    };

    const importResumeFromPdf = async (file: File, signal: AbortSignal) => {
        if (!isPdfImportConfigured(pdfConnection) || !pdfConnection) {
            toast.error(t("dashboard.resumes.importDialog.configRequired"));
            router.push("/app/dashboard/ai");
            return;
        }
        if (file.size <= 0) throw new ResumeImportError("invalidPdf");
        if (file.size > MAX_PDF_FILE_BYTES) throw new ResumeImportError("fileTooLarge");
        const headerBytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
        if (!isPdfMagicBytes(headerBytes)) throw new ResumeImportError("invalidPdf");

        const pdfMode = getModelPdfMode(pdfConnection);
        const mineruEnabled =
            Boolean(aiConfig.officialAI.mineruEnabled) &&
            (pdfConnection.provider === "official" ||
                Boolean(aiConfig.officialAI.mineruAllowByok));
        const connection = toAIConnection(pdfConnection);
        let data;
        if (pdfMode === "native" || mineruEnabled) {
            const pdfData = await readPdfAsDataUrl(file);
            if (signal.aborted) throw new ResumeImportError("cancelled");
            const prebuiltBody = buildNativePdfRequestBody(connection, pdfData, file.name, { preferMineru: mineruEnabled });
            if (prebuiltBody !== null) {
                try {
                    data = await requestNativePdfImport(
                        connection,
                        pdfData,
                        file.name,
                        signal,
                        { preferMineru: mineruEnabled, prebuiltBody }
                    );
                } catch (error) {
                    if (error instanceof ResumeImportError && error.code === "mineruFallbackRequired") {
                        const images = await extractImagesFromPdf(file);
                        if (signal.aborted) throw new ResumeImportError("cancelled");
                        data = await requestPdfImport(connection, images, false, signal, { skipMineru: true });
                    } else {
                        throw error;
                    }
                }
            } else {
                const images = await extractImagesFromPdf(file);
                if (signal.aborted) throw new ResumeImportError("cancelled");
                data = await requestPdfImport(connection, images, false, signal);
            }
        } else {
            const images = await extractImagesFromPdf(file);
            if (signal.aborted) throw new ResumeImportError("cancelled");
            data = await requestPdfImport(connection, images, false, signal);
        }

        if (!data.resume) throw new ResumeImportError("invalidOutput");
        const nameWithoutExt = file.name.replace(/\.[^.]+$/, "").trim();
        const parsed = validateResume(data.resume);
        setPendingImport({ content: parsed.resume, fileName: nameWithoutExt, source: "pdf", warnings: parsed.warnings });
        setIsImportDialogOpen(false);
    };

    const confirmImport = () => {
        if (!pendingImport) return;
        const resumeId = addResume(createResumeFromAIResult(pendingImport.content, pendingImport.fileName, locale));
        setActiveResume(resumeId);
        setPendingImport(null);
        if (pendingImport.source === "markdown") setMarkdownDraftKey(key => key + 1);
        toast.success(
            t(
                pendingImport.source === "markdown"
                    ? "dashboard.resumes.importDialog.markdownSuccess"
                    : pendingImport.source === "image"
                        ? "dashboard.resumes.importDialog.imageSuccess"
                        : "dashboard.resumes.importDialog.pdfSuccess"
            )
        );
        router.push({ to: "/app/workbench/$id", params: { id: resumeId } });
    };

    const handleJsonFileChange = async (
        event: React.ChangeEvent<HTMLInputElement>
    ) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file || isImporting) return;

        try {
            setIsImporting(true);
            await importResumeFromJson(file);
        } catch (error) {
            console.error("Import JSON error:", error);
            toast.error(t("dashboard.resumes.importError"));
        } finally {
            setIsImporting(false);
        }
    };

    const handlePdfFileChange = async (
        event: React.ChangeEvent<HTMLInputElement>
    ) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file || isImporting) return;

        const controller = new AbortController();
        importAbortRef.current = controller;
        try {
            setIsImporting(true);
            await importResumeFromPdf(file, controller.signal);
        } catch (error) {
            if (error instanceof ResumeImportError && error.code === "cancelled") {
                return;
            }
            console.error("Import PDF error:", error);
            toast.error(pdfImportErrorMessage(error, t, "invalidPdf"));
        } finally {
            if (importAbortRef.current === controller) {
                importAbortRef.current = null;
            }
            setIsImporting(false);
        }
    };

    const handleImageFileChange = async (
        event: React.ChangeEvent<HTMLInputElement>
    ) => {
        const files = event.target.files ? Array.from(event.target.files) : [];
        event.target.value = "";
        if (!files.length || isImporting) return;

        const controller = new AbortController();
        importAbortRef.current = controller;
        try {
            setIsImporting(true);
            await importResumeFromImages(files, controller.signal);
        } catch (error) {
            if (error instanceof ResumeImportError && error.code === "cancelled") {
                return;
            }
            console.error("Import image resume error:", error);
            toast.error(pdfImportErrorMessage(error, t, "invalidImage"));
        } finally {
            if (importAbortRef.current === controller) {
                importAbortRef.current = null;
            }
            setIsImporting(false);
        }
    };

    return (
        <div className="w-full pb-[env(safe-area-inset-bottom)]">
            <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.3 }}
                className="flex-1 space-y-5 sm:space-y-6 py-5 sm:py-8"
            >
                <motion.div
                    className="flex w-full flex-col gap-3 items-center justify-center px-4 sm:px-6"
                    initial={{ y: 12, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    transition={{ duration: 0.25, delay: 0.08 }}
                >
                    <Alert className="bg-emerald-50/50 dark:bg-emerald-950/25 border-emerald-200/80 dark:border-emerald-900/70">
                        <Cloud className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                        <AlertTitle className="text-emerald-900 dark:text-emerald-300">
                            {t("previewDock.cloudSync.bannerTitle")}
                        </AlertTitle>
                        <AlertDescription className="text-emerald-700/90 dark:text-emerald-400/90">
                            {t("previewDock.cloudSync.bannerDescription")}
                        </AlertDescription>
                    </Alert>
                    {legacyResumes.length > 0 && (
                        <Alert className="bg-amber-50/70 dark:bg-amber-950/25 border-amber-200/90 dark:border-amber-900/70">
                            <HardDriveUpload className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                            <AlertTitle className="text-amber-950 dark:text-amber-200">
                                {t("dashboard.resumes.legacyMigration.title", {
                                    count: legacyResumes.length,
                                })}
                            </AlertTitle>
                            <AlertDescription className="mt-1 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between text-amber-800/90 dark:text-amber-300/90">
                                <span>
                                    {t("dashboard.resumes.legacyMigration.description", {
                                        count: legacyResumes.length,
                                    })}
                                </span>
                                <div className="flex shrink-0 items-center gap-2">
                                    <Button
                                        type="button"
                                        size="sm"
                                        disabled={isMigratingLegacy}
                                        onClick={() => void handleMigrateLegacyResumes()}
                                    >
                                        {isMigratingLegacy && (
                                            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                                        )}
                                        {isMigratingLegacy
                                            ? t("dashboard.resumes.legacyMigration.migratingButton")
                                            : t("dashboard.resumes.legacyMigration.migrateButton")}
                                    </Button>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={isMigratingLegacy}
                                        onClick={handleDismissLegacyMigration}
                                    >
                                        {t("dashboard.resumes.legacyMigration.dismissButton")}
                                    </Button>
                                </div>
                            </AlertDescription>
                        </Alert>
                    )}
                </motion.div>

                <motion.div
                    className="px-4 sm:px-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
                    initial={{ y: -20, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    transition={{ duration: 0.3 }}
                >
                    <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-gray-900 dark:text-foreground">
                        {t("dashboard.resumes.myResume")}
                    </h1>
                    <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
                        <AnimatedImportButton onClick={() => setIsImportDialogOpen(true)} t={t} />
                        <motion.div
                            whileHover={{ scale: 1.05 }}
                            whileTap={{ scale: 0.95 }}
                            transition={{ type: "spring", stiffness: 400, damping: 17 }}
                        >
                            <Button
                                onClick={() => setIsCreateModalOpen(true)}
                                variant="default"
                                className="bg-gray-900 text-white hover:bg-gray-800 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
                            >
                                <Plus className="mr-2 h-4 w-4" />
                                {t("dashboard.resumes.create")}
                            </Button>
                        </motion.div>
                    </div>
                </motion.div>

                <motion.div
                    className="flex-1 w-full p-3 sm:p-6"
                    initial={{ y: 20, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    transition={{ duration: 0.3, delay: 0.2 }}
                >
                    {!isLoaded && syncError && (
                        <Alert className="mb-4 border-red-200 bg-red-50/70 text-red-800 dark:border-red-900/70 dark:bg-red-950/25 dark:text-red-300">
                            <AlertTriangle className="h-4 w-4" />
                            <AlertTitle>
                                {t("dashboard.resumes.loadFailedTitle")}
                            </AlertTitle>
                            <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                <span>{t("dashboard.resumes.loadFailedDescription")}</span>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={!userId || isLoading}
                                    onClick={() => {
                                        if (userId) {
                                            void loadResumes(userId, { force: true });
                                        }
                                    }}
                                >
                                    <RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", isLoading && "animate-spin")} />
                                    {t("dashboard.resumes.retryLoad")}
                                </Button>
                            </AlertDescription>
                        </Alert>
                    )}
                    <div className="grid grid-cols-1 min-[480px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4 sm:gap-6">
                        <motion.div
                            whileHover={{ scale: 1.02 }}
                            whileTap={{ scale: 0.98 }}
                            transition={{ type: "spring", stiffness: 400, damping: 17 }}
                            onClick={() => setIsCreateModalOpen(true)}
                        >
                            <Card
                                className={cn(
                                    "relative border border-dashed cursor-pointer transition-all duration-200 aspect-[210/297] flex flex-col",
                                    "hover:border-gray-400 hover:bg-gray-50",
                                    "dark:hover:border-primary dark:hover:bg-primary/10"
                                )}
                            >
                                <CardContent className="flex-1 p-0 text-center flex flex-col items-center justify-center">
                                    <motion.div
                                        className="mb-4 p-4 rounded-full bg-gray-100 dark:bg-primary/10"
                                        whileHover={{ rotate: 90 }}
                                        transition={{ duration: 0.2 }}
                                    >
                                        <Plus className="h-8 w-8 text-gray-600 dark:text-primary" />
                                    </motion.div>
                                    <CardTitle className="text-xl text-gray-900 dark:text-foreground px-4">
                                        {t("dashboard.resumes.newResume")}
                                    </CardTitle>
                                    <CardDescription className="mt-2 text-gray-600 dark:text-muted-foreground px-4">
                                        {t("dashboard.resumes.newResumeDescription")}
                                    </CardDescription>
                                </CardContent>
                            </Card>
                        </motion.div>

                        {isLoading && !isLoaded ? (
                            <div className="col-span-full flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                                <Loader2 className="h-4 w-4 animate-spin" />
                                <span>{t("auth.loadingResumes")}</span>
                            </div>
                        ) : (
                            <AnimatePresence>
                                {Object.entries(resumes)
                                    .sort(([, a], [, b]) => {
                                        const dateA = new Date(a.createdAt || 0).getTime();
                                        const dateB = new Date(b.createdAt || 0).getTime();
                                        return dateB - dateA;
                                    })
                                    .map(([id, resume], index) => (
                                        <ResumeCardItem
                                            key={id}
                                            id={id}
                                            resume={resume}
                                            t={t}
                                            locale={locale}
                                            router={router}
                                            deleteResume={deleteResume}
                                            duplicateResume={duplicateResume}
                                            index={index}
                                        />
                                    ))}
                            </AnimatePresence>
                        )}
                    </div>
                </motion.div>

                <CreateResumeModal
                    open={isCreateModalOpen}
                    onOpenChange={setIsCreateModalOpen}
                    onCreate={handleCreateFromModal}
                />

                <ResumeImportPreview content={pendingImport?.content ?? null} source={pendingImport?.source} warnings={pendingImport?.warnings} onCancel={() => {
                    if (pendingImport?.source === "markdown") setIsMarkdownDialogOpen(true);
                    setPendingImport(null);
                }} onConfirm={confirmImport} />
                <MarkdownImportDialog key={markdownDraftKey} open={isMarkdownDialogOpen} connection={markdownConnection} onOpenChange={setIsMarkdownDialogOpen} onConfigure={() => router.push("/app/dashboard/ai")} onParsed={(content, fileName, warnings) => setPendingImport({ content, fileName, warnings, source: "markdown" })} />
                <ImportResumeDialog
                    modelLabel={isPdfImportConfigured(pdfConnection) && pdfConnection ? modelDisplayName(pdfConnection) : t("dashboard.resumes.importDialog.modelNotConfigured")}
                    markdownModelLabel={isModelConfigured(markdownConnection) && markdownConnection ? modelDisplayName(markdownConnection) : t("dashboard.resumes.importDialog.modelNotConfigured")}
                    pdfProvider={isPdfImportConfigured(pdfConnection) ? pdfConnection?.provider : undefined}
                    markdownProvider={isModelConfigured(markdownConnection) ? markdownConnection?.provider : undefined}
                    onMarkdown={() => { setIsImportDialogOpen(false); setIsMarkdownDialogOpen(true); }}
                    onConfigure={() => router.push("/app/dashboard/ai")}
                    open={isImportDialogOpen}
                    isImporting={isImporting}
                    onCancelImport={handleCancelImport}
                    onOpenChange={setIsImportDialogOpen}
                    jsonFileInputRef={jsonFileInputRef}
                    pdfFileInputRef={pdfFileInputRef}
                    imageFileInputRef={imageFileInputRef}
                    onJsonFileChange={handleJsonFileChange}
                    onPdfFileChange={handlePdfFileChange}
                    onImageFileChange={handleImageFileChange}
                />
            </motion.div>
        </div>
    );
};
