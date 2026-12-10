import React, { useCallback, useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AlertCircle, Eye, EyeOff, Loader2, RefreshCw } from "lucide-react";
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
import {
  validateCaptchaInput,
  validateConfirmPassword,
  validatePassword,
  validateUsername,
} from "@/lib/auth-validation";

export const Route = createFileRoute("/register")({
  head: () => ({
    meta: [
      { title: "注册 - Nam简历" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  ssr: false,
  component: RegisterPage,
});

function getQueryParam(key: string): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(key);
}

function RegisterPage() {
  const t = useTranslations("auth");
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const status = useAuthStore((state) => state.status);
  const checkAuth = useAuthStore((state) => state.checkAuth);
  const register = useAuthStore((state) => state.register);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [captchaCode, setCaptchaCode] = useState("");
  const [captchaId, setCaptchaId] = useState("");
  const [captchaImage, setCaptchaImage] = useState("");
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const redirectTo = sanitizeRedirectPath(getQueryParam("redirect"));

  const loadCaptcha = useCallback(async () => {
    setCaptchaLoading(true);
    try {
      const response = await fetch("/api/auth/captcha", {
        method: "GET",
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error("Failed to load captcha");
      }
      const data = (await response.json()) as {
        captchaId: string;
        image: string;
      };
      setCaptchaId(data.captchaId);
      setCaptchaImage(data.image);
      setCaptchaCode("");
    } catch {
      setCaptchaId("");
      setCaptchaImage("");
    } finally {
      setCaptchaLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCaptcha();
  }, [loadCaptcha]);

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

    const nextErrors: Record<string, string> = {};
    const usernameErr = validateUsername(username);
    if (usernameErr) nextErrors.username = usernameErr;

    const passwordErr = validatePassword(password);
    if (passwordErr) nextErrors.password = passwordErr;

    const confirmErr = validateConfirmPassword(password, confirmPassword);
    if (confirmErr) nextErrors.confirmPassword = confirmErr;

    const captchaErr = validateCaptchaInput(captchaCode);
    if (captchaErr) nextErrors.captchaCode = captchaErr;

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setFormError(null);
      return;
    }

    if (!captchaId) {
      setFieldErrors({ captchaCode: "captchaInvalid" });
      await loadCaptcha();
      return;
    }

    setSubmitting(true);
    setFormError(null);
    setFieldErrors({});

    try {
      const result = await register({
        username,
        password,
        confirmPassword,
        captchaId,
        captchaCode,
      });

      if (!result.ok) {
        if (result.fieldErrors && Object.keys(result.fieldErrors).length > 0) {
          setFieldErrors(result.fieldErrors);
        }
        setFormError(resolveErrorText(result.error));
        // Always refresh single-use captcha after a server-side failure
        await loadCaptcha();
        return;
      }

      setPassword("");
      setConfirmPassword("");
      toast.success(t("registerSuccess"));
      router.replace(redirectTo);
    } finally {
      setSubmitting(false);
    }
  };

  const loginHref =
    redirectTo !== "/app/dashboard/resumes"
      ? `/login?redirect=${encodeURIComponent(redirectTo)}`
      : "/login";

  return (
    <AuthPageShell
      title={t("registerTitle")}
      subtitle={t("registerSubtitle")}
      footer={
        <>
          <span>{t("hasAccount")}</span>{" "}
          <Link
            href={loginHref}
            className="font-medium text-[#171717] underline underline-offset-4 hover:opacity-75"
          >
            {t("goLogin")}
          </Link>
        </>
      }
    >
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
          <Label htmlFor="register-username" className="text-sm font-medium text-neutral-800">
            {t("username")}
          </Label>
          <Input
            id="register-username"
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
          {fieldErrors.username ? (
            <p className="text-xs text-red-600">{resolveErrorText(fieldErrors.username)}</p>
          ) : (
            <p className="text-xs text-neutral-500">{t("usernameHint")}</p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="register-password" className="text-sm font-medium text-neutral-800">
            {t("password")}
          </Label>
          <div className="relative">
            <Input
              id="register-password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (fieldErrors.password) {
                  setFieldErrors((prev) => ({ ...prev, password: "" }));
                }
              }}
              placeholder={t("passwordPlaceholder")}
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

        <div className="space-y-1.5">
          <Label htmlFor="register-confirm-password" className="text-sm font-medium text-neutral-800">
            {t("confirmPassword")}
          </Label>
          <div className="relative">
            <Input
              id="register-confirm-password"
              name="confirmPassword"
              type={showConfirmPassword ? "text" : "password"}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (fieldErrors.confirmPassword) {
                  setFieldErrors((prev) => ({ ...prev, confirmPassword: "" }));
                }
              }}
              placeholder={t("confirmPasswordPlaceholder")}
              aria-invalid={Boolean(fieldErrors.confirmPassword)}
              className="h-11 rounded-lg border-neutral-300 bg-white pr-10 text-[#171717]"
            />
            <button
              type="button"
              onClick={() => setShowConfirmPassword((prev) => !prev)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-neutral-500 hover:text-neutral-800 cursor-pointer"
              aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
            >
              {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          {fieldErrors.confirmPassword && (
            <p className="text-xs text-red-600">
              {resolveErrorText(fieldErrors.confirmPassword)}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="register-captcha" className="text-sm font-medium text-neutral-800">
            {t("captcha")}
          </Label>
          <div className="flex items-stretch gap-2 sm:gap-2.5">
            <Input
              id="register-captcha"
              name="captchaCode"
              type="text"
              inputMode="text"
              autoComplete="off"
              maxLength={4}
              value={captchaCode}
              onChange={(e) => {
                setCaptchaCode(e.target.value.toUpperCase());
                if (fieldErrors.captchaCode) {
                  setFieldErrors((prev) => ({ ...prev, captchaCode: "" }));
                }
              }}
              placeholder={t("captchaPlaceholder")}
              aria-invalid={Boolean(fieldErrors.captchaCode)}
              className="h-11 min-w-0 flex-1 rounded-lg border-neutral-300 bg-white uppercase tracking-widest text-[#171717]"
            />
            <button
              type="button"
              onClick={() => void loadCaptcha()}
              disabled={captchaLoading}
              title={t("captchaRefresh")}
              aria-label={t("captchaRefresh")}
              className="relative flex h-11 w-[112px] sm:w-[132px] shrink-0 items-center justify-center overflow-hidden rounded-lg border border-neutral-300 bg-neutral-100 hover:border-neutral-400 transition-colors cursor-pointer"
            >
              {captchaImage ? (
                <img
                  src={captchaImage}
                  alt={t("captcha")}
                  width={132}
                  height={44}
                  className="h-full w-full object-cover select-none"
                  draggable={false}
                />
              ) : (
                <span className="text-xs text-neutral-500">
                  {captchaLoading ? t("captchaLoading") : t("captchaRefresh")}
                </span>
              )}
              <span className="sr-only">{t("captchaRefresh")}</span>
            </button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => void loadCaptcha()}
              disabled={captchaLoading}
              title={t("captchaRefresh")}
              aria-label={t("captchaRefresh")}
              className="h-11 w-11 shrink-0 rounded-lg border-neutral-300 bg-white text-neutral-600 hover:bg-neutral-50 cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${captchaLoading ? "animate-spin" : ""}`} />
            </Button>
          </div>
          {fieldErrors.captchaCode ? (
            <p className="text-xs text-red-600">{resolveErrorText(fieldErrors.captchaCode)}</p>
          ) : (
            <p className="text-xs text-neutral-500">{t("captchaRefresh")}</p>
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
              {t("registering")}
            </>
          ) : (
            t("registerSubmit")
          )}
        </Button>
      </form>
    </AuthPageShell>
  );
}
