import React, { useEffect } from "react";
import { Loader2 } from "lucide-react";
import { useAuthStore } from "@/store/useAuthStore";
import { useResumeStore } from "@/store/useResumeStore";
import { useAIConfigStore } from "@/store/useAIConfigStore";
import { usePathname, useRouter } from "@/lib/navigation";
import { useTranslations } from "@/i18n/compat/client";

export function sanitizeRedirectPath(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "/app/dashboard/resumes";
  const trimmed = raw.trim();
  // Reject protocol-relative ("//"), backslash-prefixed ("/\evil.com"), control chars, or auth loops.
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\r\n\t]/.test(trimmed) ||
    trimmed.startsWith("/login") ||
    trimmed.startsWith("/register")
  ) {
    return "/app/dashboard/resumes";
  }
  return trimmed;
}

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const t = useTranslations("auth");
  const router = useRouter();
  const pathname = usePathname();
  const user = useAuthStore((state) => state.user);
  const status = useAuthStore((state) => state.status);
  const sessionExpired = useAuthStore((state) => state.sessionExpired);
  const isLoggingOut = useAuthStore((state) => state.isLoggingOut);
  const checkAuth = useAuthStore((state) => state.checkAuth);
  const loadResumes = useResumeStore((state) => state.loadResumes);
  const loadOfficialAI = useAIConfigStore((state) => state.loadOfficialAI);

  useEffect(() => {
    if (status === "idle") {
      void checkAuth();
    }
  }, [status, checkAuth]);

  useEffect(() => {
    if (status === "unauthenticated" && !isLoggingOut) {
      const target = sanitizeRedirectPath(pathname);
      const params = new URLSearchParams();
      if (target && target !== "/app/dashboard/resumes") {
        params.set("redirect", target);
      }
      if (sessionExpired) {
        params.set("reason", "expired");
      }
      const query = params.toString();
      router.replace(query ? `/login?${query}` : "/login");
    }
  }, [status, isLoggingOut, sessionExpired, pathname, router]);

  useEffect(() => {
    if (status === "authenticated" && user?.id) {
      void loadResumes(user.id);
      void loadOfficialAI();
    }
  }, [status, user?.id, loadResumes, loadOfficialAI]);

  if (status === "idle" || status === "loading" || !user) {
    return (
      <div
        role="status"
        className="min-h-dvh flex flex-col items-center justify-center gap-3 bg-background text-muted-foreground"
      >
        <Loader2 className="h-6 w-6 animate-spin text-foreground/70" />
        <p className="text-sm">{t("checkingSession")}</p>
      </div>
    );
  }

  return <>{children}</>;
}
