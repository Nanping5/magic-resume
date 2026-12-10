import React, { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AlertCircle, Eye, EyeOff, Loader2 } from "lucide-react";
import { toast } from "sonner";
import Link from "@/lib/link";
import { useRouter } from "@/lib/navigation";
import { useTranslations } from "@/i18n/compat/client";
import { useAuthStore } from "@/store/useAuthStore";
import { AuthPageShell } from "@/components/auth/AuthPageShell";
import { sanitizeRedirectPath } from "@/components/auth/AuthGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/login")({
  head: () => ({
    meta: [
      { title: "登录 - Nam简历" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  ssr: false,
  component: LoginPage,
});

function getQueryParam(key: string): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(key);
}

function LoginPage() {
  const t = useTranslations("auth");
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const status = useAuthStore((state) => state.status);
  const checkAuth = useAuthStore((state) => state.checkAuth);
  const login = useAuthStore((state) => state.login);
  const clearSessionExpired = useAuthStore((state) => state.clearSessionExpired);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const redirectTo = sanitizeRedirectPath(getQueryParam("redirect"));
  const expiredNotice = getQueryParam("reason") === "expired";

  useEffect(() => {
    if (status === "idle") {
      void checkAuth();
    }
  }, [status, checkAuth]);

  useEffect(() => {
    if (status === "authenticated" && user) {
      router.replace(redirectTo);
    }
  }, [status, user, redirectTo, router]);

  useEffect(() => {
    if (expiredNotice) {
      clearSessionExpired();
    }
  }, [expiredNotice, clearSessionExpired]);

  const resolveErrorText = (code?: string) => {
    if (!code) return t("errors.unknown");
    const known = new Set([
      "usernameRequired",
      "usernameInvalid",
      "usernameTaken",
      "passwordRequired",
      "passwordWeak",
      "passwordTooLong",
      "confirmPasswordRequired",
      "passwordMismatch",
      "captchaRequired",
      "captchaInvalid",
      "invalidCredentials",
      "tooManyRequests",
      "networkError",
      "unknown",
    ]);
    return t(`errors.${known.has(code) ? code : "unknown"}`);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;

    const nextFieldErrors: Record<string, string> = {};
    if (!username.trim()) nextFieldErrors.username = "usernameRequired";
    if (!password) nextFieldErrors.password = "passwordRequired";

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      setFormError(null);
      return;
    }

    setSubmitting(true);
    setFormError(null);
    setFieldErrors({});

    try {
      const result = await login(username, password);
      if (!result.ok) {
        if (result.fieldErrors && Object.keys(result.fieldErrors).length > 0) {
          setFieldErrors(result.fieldErrors);
        }
        setFormError(resolveErrorText(result.error));
        return;
      }

      setPassword("");
      toast.success(t("loginSuccess"));
      router.replace(redirectTo);
    } finally {
      setSubmitting(false);
    }
  };

  const registerHref =
    redirectTo !== "/app/dashboard/resumes"
      ? `/register?redirect=${encodeURIComponent(redirectTo)}`
      : "/register";

  return (
    <AuthPageShell
      title={t("loginTitle")}
      subtitle={t("loginSubtitle")}
      footer={
        <>
          <span>{t("noAccount")}</span>{" "}
          <Link
            href={registerHref}
            className="font-medium text-[#171717] underline underline-offset-4 hover:opacity-75"
          >
            {t("goRegister")}
          </Link>
        </>
      }
    >
      {expiredNotice && !formError && (
        <div
          role="alert"
          className="mb-5 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{t("sessionExpired")}</span>
        </div>
      )}

      {formError && (
        <div
          role="alert"
          className="mb-5 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-700"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{formError}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div className="space-y-1.5">
          <Label htmlFor="login-username" className="text-sm font-medium text-neutral-800">
            {t("username")}
          </Label>
          <Input
            id="login-username"
            name="username"
            type="text"
            autoComplete="username"
            autoFocus
            value={username}
            onChange={(e) => {
              setUsername(e.target.value);
              if (fieldErrors.username) {
                setFieldErrors((prev) => ({ ...prev, username: "" }));
              }
            }}
            placeholder={t("usernamePlaceholder")}
            aria-invalid={Boolean(fieldErrors.username)}
            className="h-11 rounded-lg border-neutral-300 bg-white text-[#171717]"
          />
          {fieldErrors.username && (
            <p className="text-xs text-red-600">{resolveErrorText(fieldErrors.username)}</p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="login-password" className="text-sm font-medium text-neutral-800">
            {t("password")}
          </Label>
          <div className="relative">
            <Input
              id="login-password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (fieldErrors.password) {
                  setFieldErrors((prev) => ({ ...prev, password: "" }));
                }
              }}
              placeholder={t("loginPasswordPlaceholder")}
              aria-invalid={Boolean(fieldErrors.password)}
              className="h-11 rounded-lg border-neutral-300 bg-white pr-10 text-[#171717]"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-neutral-500 hover:text-neutral-800 cursor-pointer"
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          {fieldErrors.password && (
            <p className="text-xs text-red-600">{resolveErrorText(fieldErrors.password)}</p>
          )}
        </div>

        <Button
          type="submit"
          disabled={submitting}
          className="mt-2 h-11 w-full rounded-lg bg-[#171717] text-white hover:bg-[#303030] cursor-pointer"
        >
          {submitting ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {t("loggingIn")}
            </>
          ) : (
            t("loginSubmit")
          )}
        </Button>
      </form>
    </AuthPageShell>
  );
}
