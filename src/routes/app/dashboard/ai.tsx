import { createFileRoute } from "@tanstack/react-router";
import { OFFICIAL_AI_PROVIDER, VISIBLE_AI_PROVIDERS } from "@/config/ai-models";
import AISettingsPage from "@/app/app/dashboard/ai/page";

const SEARCHABLE_PROVIDERS = [OFFICIAL_AI_PROVIDER, ...VISIBLE_AI_PROVIDERS] as const;

export const Route = createFileRoute("/app/dashboard/ai")({
  validateSearch: (
    search: Record<string, unknown>
  ): { provider?: (typeof SEARCHABLE_PROVIDERS)[number] } => {
    const provider = SEARCHABLE_PROVIDERS.find(
      (item) => item === search.provider
    );
    return provider ? { provider } : {};
  },
  component: AISettingsPage,
});
