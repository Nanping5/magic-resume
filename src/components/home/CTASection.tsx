import { useTranslations } from "@/i18n/compat/client";
import Link from "@/lib/link";
import { useAuthStore } from "@/store/useAuthStore";

export default function CTASection() {
  const t = useTranslations("home.cta");
  const user = useAuthStore((state) => state.user);

  return (
    <section className="landing-closing">
      <div className="landing-shell">
        <div className="landing-closing-copy">
          <h2>{t("title")}</h2>
          <p>{t("description")}</p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3">
          {user ? (
            <Link href="/app/dashboard/resumes" className="landing-button">
              {t("dashboardButton")}
            </Link>
          ) : (
            <>
              <Link href="/register" className="landing-button">
                {t("button")}
              </Link>
              <Link
                href="/login"
                className="landing-button landing-button-secondary"
              >
                {t("loginButton")}
              </Link>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
