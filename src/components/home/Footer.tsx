import { useLocale, useTranslations } from "@/i18n/compat/client";
import Link from "@/lib/link";

export default function Footer() {
  const locale = useLocale();
  const t = useTranslations("home.redesign");
  const headerT = useTranslations("home.header");

  return (
    <footer className="landing-footer">
      <div className="landing-nav-shell">
        <Link href={`/${locale}`} className="landing-brand">
          <span>Nam简历</span>
        </Link>
        <p>{t("footer.note")}</p>
        <div className="flex items-center gap-5 text-sm">
          <Link href="/login">{headerT("login")}</Link>
          <Link href="/register">{headerT("register")}</Link>
          <span className="text-neutral-500">{t("footer.copyright")}</span>
        </div>
      </div>
    </footer>
  );
}
