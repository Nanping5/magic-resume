import { useTranslations } from "@/i18n/compat/client";
import ThemeSettings from "./ThemeSettings";
import LanguageSettings from "./LanguageSettings";

const SettingsPage = () => {
  const t = useTranslations();

  return (
    <div className="mx-auto w-full max-w-[1600px] px-3.5 py-5 sm:px-6 sm:py-8 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
      <header className="mb-5 sm:mb-8">
        <div className="flex min-h-[44px] sm:min-h-[50px] flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
            {t("dashboard.settings.title")}
          </h1>
        </div>
      </header>

      <div className="space-y-5">
        <div className="grid gap-5 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <ThemeSettings />
          </div>
          <div className="lg:col-span-5">
            <LanguageSettings />
          </div>
        </div>
      </div>
    </div>
  );
};
export const runtime = "edge";

export default SettingsPage;
