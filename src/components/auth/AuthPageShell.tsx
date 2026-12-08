import React from "react";
import { ArrowLeft } from "lucide-react";
import Link from "@/lib/link";
import Logo from "@/components/shared/Logo";
import { useLocaleSwitch } from "@/hooks/useLocaleSwitch";
import { useTranslations } from "@/i18n/compat/client";

interface AuthPageShellProps {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  footer: React.ReactNode;
}

export function AuthPageShell({
  title,
  subtitle,
  children,
  footer,
}: AuthPageShellProps) {
  const { locale, switchLocale } = useLocaleSwitch();
  const t = useTranslations("auth");

  return (
    <div className="min-h-dvh flex flex-col bg-[#fafafa] text-[#171717]">
      <header className="w-full border-b border-neutral-200/80 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 sm:h-16 max-w-5xl items-center justify-between px-3.5 sm:px-6">
          <Link
            href={`/${locale}`}
            className="inline-flex items-center gap-2 text-base sm:text-lg font-bold tracking-tight text-[#171717] hover:opacity-85 transition-opacity"
          >
            <Logo size={32} />
            <span>{t("brandName")}</span>
          </Link>
          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => switchLocale(locale === "zh" ? "en" : "zh")}
              className="inline-flex h-9 min-w-9 items-center justify-center rounded-md px-2.5 text-xs font-medium text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 transition-colors cursor-pointer"
            >
              {locale === "zh" ? "EN" : "中"}
            </button>
            <Link
              href={`/${locale}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 sm:px-3 text-xs sm:text-sm text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 transition-colors"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>{t("backToHome")}</span>
            </Link>
          </div>
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-3.5 py-6 sm:px-4 sm:py-14">
        <div className="w-full max-w-[440px]">
          <div className="rounded-2xl border border-neutral-200/90 bg-white p-5 sm:p-8 shadow-[0_1px_3px_rgba(0,0,0,0.03),0_12px_32px_rgba(0,0,0,0.04)]">
            <div className="mb-5 sm:mb-6 space-y-1.5">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-[#171717]">
                {title}
              </h1>
              <p className="text-sm text-neutral-500 leading-relaxed">
                {subtitle}
              </p>
            </div>
            {children}
          </div>
          <div className="mt-5 text-center text-sm text-neutral-600">
            {footer}
          </div>
        </div>
      </main>
    </div>
  );
}
