import { useEffect, useState } from "react";
import { ArrowUpRight, LogOut, Menu, User, X } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "@/i18n/compat/client";
import { useLocaleSwitch } from "@/hooks/useLocaleSwitch";
import Link from "@/lib/link";
import Logo from "@/components/shared/Logo";
import { useAuthStore } from "@/store/useAuthStore";

export default function LandingHeader() {
  const { locale, switchLocale } = useLocaleSwitch();
  const t = useTranslations("home.redesign");
  const headerT = useTranslations("home.header");
  const authT = useTranslations("auth");
  const commonT = useTranslations("common");
  const [open, setOpen] = useState(false);

  const user = useAuthStore((state) => state.user);
  const status = useAuthStore((state) => state.status);
  const checkAuth = useAuthStore((state) => state.checkAuth);
  const logout = useAuthStore((state) => state.logout);

  useEffect(() => {
    if (status === "idle") {
      void checkAuth();
    }
  }, [status, checkAuth]);

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open]);

  const handleLogout = async () => {
    await logout();
    setOpen(false);
    toast.success(authT("logoutSuccess"));
  };

  return (
    <header className="landing-header">
      <a className="landing-skip" href="#main-content">
        {t("nav.skip")}
      </a>
      <div className="landing-nav-shell">
        <Link
          href={`/${locale}`}
          className="landing-brand"
          aria-label={t("nav.home")}
        >
          <Logo size={36} className="landing-brand-logo" />
          <span>{commonT("title")}</span>
        </Link>
        <div className="landing-header-actions">
          <Link
            href={locale === "zh" ? "/en" : "/zh"}
            onClick={(event) => {
              event.preventDefault();
              switchLocale(locale === "zh" ? "en" : "zh");
            }}
            className="landing-icon-button landing-language cursor-pointer"
            aria-label={t("nav.language")}
          >
            {locale === "zh" ? "EN" : "中"}
          </Link>

          {user ? (
            <>
              <div className="landing-header-github">
                <span className="inline-flex items-center gap-1.5 rounded-md bg-neutral-100 px-3 py-1.5 text-xs font-medium text-neutral-700">
                  <User size={14} />
                  <span>{user.username}</span>
                </span>
              </div>
              <Link
                href="/app/dashboard/resumes"
                className="landing-button landing-nav-cta"
              >
                {headerT("startButton")}
              </Link>
              <div className="landing-header-github">
                <button
                  type="button"
                  onClick={handleLogout}
                  className="landing-github-button cursor-pointer px-3 gap-1.5"
                >
                  <LogOut size={14} />
                  <span>{headerT("logout")}</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="landing-header-github">
                <Link
                  href="/login"
                  className="landing-button landing-button-secondary landing-nav-cta"
                >
                  {headerT("login")}
                </Link>
              </div>
              <Link
                href="/register"
                className="landing-button landing-nav-cta"
              >
                {headerT("register")}
              </Link>
            </>
          )}

          <button
            type="button"
            className="landing-icon-button landing-menu-toggle"
            aria-expanded={open}
            aria-controls="landing-menu"
            aria-label={open ? t("nav.close") : t("nav.menu")}
            onClick={() => setOpen(!open)}
          >
            {open ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>
      </div>
      {open && (
        <nav
          className="landing-mobile-nav"
          id="landing-menu"
          aria-label={t("nav.label")}
        >
          {user ? (
            <>
              <div className="flex items-center justify-center gap-2 py-2 text-sm font-medium text-neutral-700">
                <User size={15} />
                <span>{user.username}</span>
              </div>
              <Link
                href="/app/dashboard/resumes"
                className="landing-button"
                onClick={() => setOpen(false)}
              >
                {headerT("startButton")}
                <ArrowUpRight size={16} />
              </Link>
              <button
                type="button"
                onClick={handleLogout}
                className="landing-button landing-button-secondary cursor-pointer"
              >
                <LogOut size={15} />
                {headerT("logout")}
              </button>
            </>
          ) : (
            <>
              <Link
                href="/login"
                className="landing-button landing-button-secondary"
                onClick={() => setOpen(false)}
              >
                {headerT("login")}
              </Link>
              <Link
                href="/register"
                className="landing-button"
                onClick={() => setOpen(false)}
              >
                {headerT("register")}
                <ArrowUpRight size={16} />
              </Link>
            </>
          )}
        </nav>
      )}
    </header>
  );
}
