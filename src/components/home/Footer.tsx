import { useLocale, useTranslations } from "@/i18n/compat/client";
import Link from "@/lib/link";
import { useAuthStore } from "@/store/useAuthStore";

export default function Footer() {
  const locale = useLocale();
  const t = useTranslations("home.redesign");
  const headerT = useTranslations("home.header");
  const commonT = useTranslations("common");
  const user = useAuthStore((state) => state.user);

  return (
    <footer className="landing-footer">
      <div className="landing-nav-shell">
        <Link href={`/${locale}`} className="landing-brand">
          <span>{commonT("title")}</span>
        </Link>
        <p>{t("footer.note")}</p>
        <div className="landing-footer-meta flex items-center gap-5 text-sm">
          {user ? (
            <Link href="/app/dashboard/resumes">{headerT("startButton")}</Link>
          ) : (
            <>
              <Link href="/login">{headerT("login")}</Link>
              <Link href="/register">{headerT("register")}</Link>
            </>
          )}
          <span className="text-neutral-500">{t("footer.copyright")}</span>
        </div>
      </div>
    </footer>
  );
}
