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

export type AuthSyncMessage =
  | { type: "logout"; senderId: string; ts: number }
  | { type: "login"; senderId: string; user: AuthUser; ts: number };

interface AuthStore {
  user: AuthUser | null;
  status: AuthStatus;
  sessionExpired: boolean;
  isLoggingOut: boolean;

  checkAuth: (options?: { force?: boolean }) => Promise<AuthUser | null>;
  login: (username: string, password: string) => Promise<AuthActionResult>;
  register: (input: {
    username: string;
    password: string;
    confirmPassword: string;
    captchaId: string;
    captchaCode: string;
  }) => Promise<AuthActionResult>;
  logout: (options?: { keepLoggingOut?: boolean }) => Promise<void>;
  clearLoggingOut: () => void;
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
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, 3000);
  });
  try {
    await Promise.race([
      Promise.allSettled(hooks.map((hook) => hook())).then(() => undefined),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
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

const AUTH_SYNC_CHANNEL_NAME = "nam-resume-auth-sync";
const AUTH_SYNC_STORAGE_KEY = "nam-resume-auth-sync-event";
const TAB_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;

let inFlightCheck: Promise<AuthUser | null> | null = null;
let authEpoch = 0;
let lastExternalSyncKey = "";
let authSyncChannel: BroadcastChannel | null = null;

function getAuthSyncChannel(): BroadcastChannel | null {
  if (typeof document === "undefined" || typeof BroadcastChannel === "undefined") {
    return null;
  }
  if (!authSyncChannel) {
    try {
      authSyncChannel = new BroadcastChannel(AUTH_SYNC_CHANNEL_NAME);
      (authSyncChannel as unknown as { unref?: () => void }).unref?.();
    } catch {
      authSyncChannel = null;
    }
  }
  return authSyncChannel;
}

function broadcastAuthSync(
  event: { type: "logout" } | { type: "login"; user: AuthUser }
) {
  if (typeof document === "undefined") return;
  const message: AuthSyncMessage =
    event.type === "logout"
      ? { type: "logout", senderId: TAB_ID, ts: Date.now() }
      : { type: "login", senderId: TAB_ID, user: event.user, ts: Date.now() };
  try {
    getAuthSyncChannel()?.postMessage(message);
  } catch {
    // Ignore channel errors
  }
  try {
    window.localStorage?.setItem(AUTH_SYNC_STORAGE_KEY, JSON.stringify(message));
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

export function applyExternalAuthSync(message: AuthSyncMessage): void {
  if (!message || typeof message !== "object") return;
  if (message.senderId === TAB_ID) return;
  const dedupeKey = `${message.senderId}:${message.ts}:${message.type}:${message.type === "login" ? message.user?.id : ""}`;
  if (dedupeKey === lastExternalSyncKey) return;
  lastExternalSyncKey = dedupeKey;

  if (message.type === "logout") {
    authEpoch += 1;
    notifySessionReset();
    useAuthStore.setState({
      user: null,
      status: "unauthenticated",
      sessionExpired: false,
      isLoggingOut: false,
    });
    return;
  }

  if (message.type === "login" && message.user?.id) {
    const state = useAuthStore.getState();
    const prevUserId = state.user?.id;
    if (prevUserId !== message.user.id || state.status !== "authenticated") {
      authEpoch += 1;
      notifySessionReset();
      useAuthStore.setState({
        user: message.user,
        status: "authenticated",
        sessionExpired: false,
        isLoggingOut: false,
      });
    }
  }
}

export const useAuthStore = create<AuthStore>((set, get) => ({
  user: null,
  status: "idle",
  sessionExpired: false,
  isLoggingOut: false,

  checkAuth: async (options) => {
    const { status, user } = get();
    if (!options?.force && status === "authenticated" && user) {
      return user;
    }
    if (inFlightCheck && !options?.force) {
      return inFlightCheck;
    }

    if (options?.force) {
      authEpoch += 1;
    }
    const epochAtStart = authEpoch;
    set({ status: "loading", isLoggingOut: false });

    let task: Promise<AuthUser | null> | null = null;
    task = (async () => {
      try {
        const response = await fetch("/api/auth/me", {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        });

        if (epochAtStart !== authEpoch) {
          return get().user;
        }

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
        if (epochAtStart !== authEpoch) {
          return get().user;
        }

        if (data.user?.id) {
          const prevUserId = get().user?.id;
          if (prevUserId && prevUserId !== data.user.id) {
            notifySessionReset();
          }
          set({
            user: data.user,
            status: "authenticated",
            sessionExpired: false,
            isLoggingOut: false,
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
        if (epochAtStart !== authEpoch) {
          return get().user;
        }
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

      authEpoch += 1;
      notifySessionReset();
      set({
        user: data.user,
        status: "authenticated",
        sessionExpired: false,
        isLoggingOut: false,
      });
      broadcastAuthSync({ type: "login", user: data.user });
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

      authEpoch += 1;
      notifySessionReset();
      set({
        user: data.user,
        status: "authenticated",
        sessionExpired: false,
        isLoggingOut: false,
      });
      broadcastAuthSync({ type: "login", user: data.user });
      return { ok: true };
    } catch {
      return { ok: false, error: "networkError" };
    }
  },

  logout: async (options) => {
    authEpoch += 1;
    set({ isLoggingOut: true });
    try {
      await runBeforeLogoutHooks();
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
      });
    } catch {
      // Even on network failure, clear client session state
    } finally {
      authEpoch += 1;
      notifySessionReset();
      set({
        user: null,
        status: "unauthenticated",
        sessionExpired: false,
        isLoggingOut: Boolean(options?.keepLoggingOut),
      });
      broadcastAuthSync({ type: "logout" });
    }
  },

  clearLoggingOut: () => {
    set({ isLoggingOut: false });
  },

  handleUnauthorized: () => {
    const wasAuthenticated = get().status === "authenticated" || get().user !== null;
    authEpoch += 1;
    notifySessionReset();
    set({
      user: null,
      status: "unauthenticated",
      sessionExpired: wasAuthenticated,
      isLoggingOut: false,
    });
    broadcastAuthSync({ type: "logout" });
  },

  clearSessionExpired: () => {
    set({ sessionExpired: false });
  },
}));

if (typeof document !== "undefined" && typeof window !== "undefined") {
  const channel = getAuthSyncChannel();
  const handleChannelMessage = (event: MessageEvent<AuthSyncMessage>) => {
    applyExternalAuthSync(event.data);
  };
  channel?.addEventListener("message", handleChannelMessage);

  const handleStorageEvent = (event: StorageEvent) => {
    if (event.key !== AUTH_SYNC_STORAGE_KEY || !event.newValue) return;
    try {
      const parsed = JSON.parse(event.newValue) as AuthSyncMessage;
      applyExternalAuthSync(parsed);
    } catch {
      // Ignore malformed cross-tab payload
    }
  };
  window.addEventListener("storage", handleStorageEvent);

  import.meta.hot?.dispose(() => {
    channel?.removeEventListener("message", handleChannelMessage);
    channel?.close();
    authSyncChannel = null;
    window.removeEventListener("storage", handleStorageEvent);
  });
}
