import { create } from "zustand";

export interface AuthUser {
  id: string;
  username: string;
  createdAt: string;
}

export type AuthStatus = "idle" | "loading" | "authenticated" | "unauthenticated";

export interface AuthActionResult {
  ok: boolean;
  error?: string;
  fieldErrors?: Record<string, string>;
}

interface AuthStore {
  user: AuthUser | null;
  status: AuthStatus;
  sessionExpired: boolean;

  checkAuth: (options?: { force?: boolean }) => Promise<AuthUser | null>;
  login: (username: string, password: string) => Promise<AuthActionResult>;
  register: (input: {
    username: string;
    password: string;
    confirmPassword: string;
    captchaId: string;
    captchaCode: string;
  }) => Promise<AuthActionResult>;
  logout: () => Promise<void>;
  handleUnauthorized: () => void;
  clearSessionExpired: () => void;
}

type SessionResetListener = () => void;
const sessionResetListeners = new Set<SessionResetListener>();
type BeforeLogoutHook = () => Promise<void>;
const beforeLogoutHooks = new Set<BeforeLogoutHook>();

export function registerSessionResetListener(listener: SessionResetListener): () => void {
  sessionResetListeners.add(listener);
  return () => {
    sessionResetListeners.delete(listener);
  };
}

export function registerBeforeLogoutHook(hook: BeforeLogoutHook): () => void {
  beforeLogoutHooks.add(hook);
  return () => {
    beforeLogoutHooks.delete(hook);
  };
}

async function runBeforeLogoutHooks() {
  const hooks = Array.from(beforeLogoutHooks);
  if (hooks.length === 0) return;
  const timeout = new Promise<void>((resolve) => {
    setTimeout(resolve, 3000);
  });
  await Promise.race([
    Promise.allSettled(hooks.map((hook) => hook())).then(() => undefined),
    timeout,
  ]);
}

function notifySessionReset() {
  for (const listener of Array.from(sessionResetListeners)) {
    try {
      listener();
    } catch (error) {
      console.error("[auth-store] session reset listener failed:", error);
    }
  }
}

let inFlightCheck: Promise<AuthUser | null> | null = null;

export const useAuthStore = create<AuthStore>((set, get) => ({
  user: null,
  status: "idle",
  sessionExpired: false,

  checkAuth: async (options) => {
    const { status, user } = get();
    if (!options?.force && status === "authenticated" && user) {
      return user;
    }
    if (inFlightCheck && !options?.force) {
      return inFlightCheck;
    }

    set({ status: "loading" });

    let task: Promise<AuthUser | null> | null = null;
    task = (async () => {
      try {
        const response = await fetch("/api/auth/me", {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        });

        if (!response.ok) {
          const prevUser = get().user;
          if (response.status === 401 || response.status === 403 || !prevUser) {
            set({ user: null, status: "unauthenticated" });
            if (prevUser) {
              notifySessionReset();
            }
          } else {
            // Preserve authenticated session on transient 429/5xx responses
            set({ user: prevUser, status: "authenticated" });
          }
          return null;
        }

        const data = (await response.json()) as { user?: AuthUser };
        if (data.user?.id) {
          const prevUserId = get().user?.id;
          if (prevUserId && prevUserId !== data.user.id) {
            notifySessionReset();
          }
          set({
            user: data.user,
            status: "authenticated",
            sessionExpired: false,
          });
          return data.user;
        }

        const prevUser = get().user;
        set({ user: null, status: "unauthenticated" });
        if (prevUser) {
          notifySessionReset();
        }
        return null;
      } catch {
        const prevUser = get().user;
        if (prevUser) {
          set({ user: prevUser, status: "authenticated" });
          return prevUser;
        }
        set({ user: null, status: "unauthenticated" });
        return null;
      } finally {
        if (inFlightCheck === task) {
          inFlightCheck = null;
        }
      }
    })();

    inFlightCheck = task;
    return task;
  },

  login: async (username, password) => {
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim(), password }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        user?: AuthUser;
        error?: string;
        fieldErrors?: Record<string, string>;
      };

      if (!response.ok || !data.user) {
        return {
          ok: false,
          error: data.error || "invalidCredentials",
          fieldErrors: data.fieldErrors,
        };
      }

      notifySessionReset();
      set({
        user: data.user,
        status: "authenticated",
        sessionExpired: false,
      });
      return { ok: true };
    } catch {
      return { ok: false, error: "networkError" };
    }
  },

  register: async (input) => {
    try {
      const response = await fetch("/api/auth/register", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: input.username.trim(),
          password: input.password,
          confirmPassword: input.confirmPassword,
          captchaId: input.captchaId,
          captchaCode: input.captchaCode.trim(),
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        user?: AuthUser;
        error?: string;
        fieldErrors?: Record<string, string>;
      };

      if (!response.ok || !data.user) {
        return {
          ok: false,
          error: data.error || "unknown",
          fieldErrors: data.fieldErrors,
        };
      }

      notifySessionReset();
      set({
        user: data.user,
        status: "authenticated",
        sessionExpired: false,
      });
      return { ok: true };
    } catch {
      return { ok: false, error: "networkError" };
    }
  },

  logout: async () => {
    try {
      await runBeforeLogoutHooks();
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
      });
    } catch {
      // Even on network failure, clear client session state
    } finally {
      notifySessionReset();
      set({
        user: null,
        status: "unauthenticated",
        sessionExpired: false,
      });
    }
  },

  handleUnauthorized: () => {
    const wasAuthenticated = get().status === "authenticated" || get().user !== null;
    notifySessionReset();
    set({
      user: null,
      status: "unauthenticated",
      sessionExpired: wasAuthenticated,
    });
  },

  clearSessionExpired: () => {
    set({ sessionExpired: false });
  },
}));
