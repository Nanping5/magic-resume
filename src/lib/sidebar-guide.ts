export const SIDEBAR_GUIDE_STORAGE_KEY = "nam-resume-sidebar-guide-dismissed";
const MAX_STORED_IDS = 500;

export interface MinimalStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

function getDefaultStorage(): MinimalStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readDismissedSidebarGuideIds(
  storage: MinimalStorage | null = getDefaultStorage()
): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SIDEBAR_GUIDE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string" && id.trim().length > 0);
  } catch {
    return [];
  }
}

/**
 * Returns true if the sidebar layout onboarding tooltip should be shown for
 * the given resume ID. Each resume ID shows the tooltip at most once until
 * dismissed; creating and opening a new resume produces a new ID and shows once.
 */
export function shouldShowSidebarGuide(
  resumeId: string | null | undefined,
  storage: MinimalStorage | null = getDefaultStorage()
): boolean {
  if (!resumeId || !resumeId.trim()) return false;
  const dismissed = readDismissedSidebarGuideIds(storage);
  return !dismissed.includes(resumeId);
}

/**
 * Permanently dismisses the sidebar onboarding tooltip for this resume ID.
 */
export function dismissSidebarGuide(
  resumeId: string | null | undefined,
  storage: MinimalStorage | null = getDefaultStorage()
): void {
  if (!resumeId || !resumeId.trim() || !storage) return;
  const existing = readDismissedSidebarGuideIds(storage);
  if (existing.includes(resumeId)) return;
  const next = [...existing, resumeId].slice(-MAX_STORED_IDS);
  try {
    storage.setItem(SIDEBAR_GUIDE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors gracefully
  }
}
