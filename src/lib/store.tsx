"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  accountAccessError,
  emptyState,
  normalizeFarmState,
  registerDemoEmployee,
  visibleState,
} from "./domain";
import { createDemoState, DEMO_PASSWORD } from "./seed";
import { refreshInterval, SessionSync } from "./session-sync";
import { ApiError } from "./request-errors";
import { readApiResponse } from "./api-response";
import { commandPhotoForm } from "./command-photo";
import { requestTimeout } from "./request-timeout";
import { isPriceSyncResponse, mergePriceSync, refreshKind, validPriceCursor } from "./price-sync";
import { isReceiptDelta, mergeReceiptDelta } from "./receipt-delta";
import { legacyReceiptIdentity } from "./legacy-receipt";
import { MediaCache, mediaPath } from "./media-cache";
import { readPendingRequestIds, rememberCommandRequest } from "./request-retries";
import { detachBrowserPush } from "./push-client";
import { deviceRequest, nativePlatform, type PushRoute } from "./native-push";
import { demoLoginUser, demoPasswordMatches, parseDemoCredentials, persistDemoData, renameDemoCredential, type DemoCredentials } from "./demo-credentials";
import { withUsernames } from "./usernames";
import { applyDemoWrite, withDemoWriteLock } from "./demo-writes";
import { demoTeamActivity } from "./team-activity";
import {
  AUTH_SESSION_KEY,
  clearSession,
  isExpiredSession,
  parseSession,
  restoreSession,
  saveSession,
} from "./auth-session";
export {
  isUncertainWriteError,
  shouldPreserveUnconfirmedWrite,
} from "./request-errors";
import type {
  CommandPayload,
  MediaReference,
  PriceSyncResponse,
  RegistrationAvailability,
  RegistrationInput,
  RegistrationResult,
  State,
  TeamActivity,
  User,
} from "./types";

export type FarmMode = "demo" | "live";
export interface PriceSync {
  lastSuccessAt: number | null;
  refreshing: boolean;
  error: string | null;
}
const emptyPriceSync: PriceSync = {
  lastSuccessAt: null,
  refreshing: false,
  error: null,
};
interface FarmContextValue {
  state: State;
  user: User | null;
  mode: FarmMode;
  loading: boolean;
  sessionRecovery: boolean;
  error: string | null;
  priceSync: PriceSync;
  login: (identifier: string, password: string) => Promise<void>;
  registrationStatus: () => Promise<RegistrationAvailability>;
  register: (input: RegistrationInput) => Promise<RegistrationResult>;
  logout: () => Promise<void>;
  command: (
    action: string,
    payload: CommandPayload,
    requestId?: string,
  ) => Promise<State>;
  loadMedia: (reference: MediaReference) => Promise<Blob>;
  teamActivity: (from: string, to: string, signal?: AbortSignal) => Promise<TeamActivity>;
  refresh: () => Promise<void>;
  pushRequest: <T>(
    action: PushRoute,
    body?: unknown,
    expectedUserId?: string,
  ) => Promise<T>;
}
const Context = createContext<FarmContextValue | undefined>(undefined);
const STORAGE_KEY = "ternaku.demo.v1";
const DEMO_USER_KEY = "ternaku.demo.user";
const DEMO_AUTH_KEY = "ternaku.demo.credentials";
const RETRY_KEY = "ternaku.api.pending";
const API_URL = (
  process.env.NEXT_PUBLIC_API_URL || "https://api.buildmanagement.id/ternaku"
).replace(/\/$/, "");
const mode: FarmMode =
  process.env.NEXT_PUBLIC_DEMO_MODE === "true" ? "demo" : "live";
function isState(value: unknown): value is State {
  if (!value || typeof value !== "object") return false;
  return [
    "users",
    "barns",
    "productions",
    "pickups",
    "sales",
    "prices",
    "feeds",
    "feed_purchases",
    "feed_usages",
    "notifications",
    "activity",
    "corrections",
  ].every((key) => Array.isArray((value as Record<string, unknown>)[key]));
}
async function passwordHash(email: string, password: string): Promise<string> {
  return digest(`ternaku-demo:${email}:${password}`);
}
async function digest(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
// Login/bootstrap negotiate this before the first write, including on older installations.
let supportsPhotoForm = false;
async function request<T>(
  path: string,
  token: string | null,
  body?: unknown,
  photoForm?: FormData,
  signal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), requestTimeout(path, body));
  try {
    const response = await fetch(`${API_URL}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Accept: "application/json",
        ...(body === undefined || photoForm ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: photoForm ?? JSON.stringify(body) }),
      signal: controller.signal,
      cache: "no-store",
    });
    if (response.ok) supportsPhotoForm = response.headers.get("X-Ternaku-Photo-Upload") === "multipart";
    // An older API explicitly rejects multipart before executing a command.
    if (photoForm && response.status === 415) return await request<T>(path, token, body);
    return await readApiResponse<T>(response);
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError")
      throw new Error(
        path === "/commands"
          ? "Koneksi terlalu lambat untuk memastikan hasil penyimpanan. Data mungkin sudah tersimpan. Coba lagi tanpa mengubah isian."
          : "Memuat data terlalu lama. Periksa koneksi internet, lalu coba kembali.",
      );
    if (cause instanceof TypeError)
      throw new Error(
        path === "/commands"
          ? "Koneksi terputus saat menyimpan. Data mungkin sudah tersimpan. Sambungkan internet, lalu coba lagi tanpa mengubah isian."
          : "Belum dapat terhubung ke server. Periksa koneksi internet, lalu coba kembali.",
      );
    throw cause;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

async function requestMedia(reference: MediaReference, token: string): Promise<Blob> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch(`${API_URL}${mediaPath(reference)}`, {
      headers: { Accept: "image/jpeg, image/png, image/webp", Authorization: `Bearer ${token}` },
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) {
      await readApiResponse(response);
      throw new ApiError(`Foto belum dapat dimuat (HTTP ${response.status}).`, response.status);
    }
    const mime = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
    if (!mime || !["image/jpeg", "image/png", "image/webp"].includes(mime))
      throw new Error("Server belum mengirim foto yang dapat dibaca.");
    const blob = await response.blob();
    if (!blob.size) throw new Error("Foto masih kosong. Coba muat kembali.");
    return blob;
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError")
      throw new Error("Foto terlalu lama dimuat. Periksa koneksi internet, lalu coba kembali.");
    if (cause instanceof TypeError)
      throw new Error("Foto belum dapat dimuat. Periksa koneksi internet, lalu coba kembali.");
    throw cause;
  } finally {
    clearTimeout(timeout);
  }
}

export function FarmProvider({ children }: { children: ReactNode }) {
  const [allState, setAllState] = useState<State>(emptyState);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionRecovery, setSessionRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [priceSync, setPriceSync] = useState<PriceSync>(emptyPriceSync);
  const sync = useRef(new SessionSync());
  const stateRef = useRef(allState);
  const userRef = useRef(user);
  const tokenRef = useRef<string | null>(null);
  const sessionUserId = useRef<string | null>(null);
  const authEpoch = useRef(0);
  // Preserve command order within one browser session: a slower full response
  // must never replace a newly merged invoice or its confirmed carried balance.
  const liveCommandTail = useRef(Promise.resolve());
  // Password-derived retry keys must never be persisted as a guessing oracle.
  const sensitiveCommandRetries = useRef(new Map<string, string>());
  const lastFullRefresh = useRef(0);
  const mediaCache = useRef(new MediaCache());
  const commit = useCallback((next: State, checkedPrices = true) => {
    next = normalizeFarmState(next);
    stateRef.current = next;
    setAllState(next);
    if (checkedPrices) setPriceSync((previous) => ({
      ...previous,
      lastSuccessAt: Date.now(),
      error: null,
    }));
    if (userRef.current) {
      const updated = next.users.find(
        (u) => u.id === userRef.current?.id && !accountAccessError(u),
      );
      if (updated) {
        if (userRef.current.role !== updated.role || !!userRef.current.can_check_stock !== !!updated.can_check_stock) {
          sensitiveCommandRetries.current.clear();
          mediaCache.current.clear();
        }
        userRef.current = updated;
        setUser(updated);
      } else {
        userRef.current = null;
        setUser(null);
      }
    }
  }, []);
  const setSessionUser = useCallback((next: User | null) => {
    if (userRef.current?.id !== next?.id || userRef.current?.role !== next?.role || !!userRef.current?.can_check_stock !== !!next?.can_check_stock) {
      sensitiveCommandRetries.current.clear();
      sync.current.invalidate();
      liveCommandTail.current = Promise.resolve();
      mediaCache.current.clear();
      lastFullRefresh.current = 0;
    }
    userRef.current = next;
    setUser(next);
  }, []);
  const invalidateSession = useCallback(() => {
    const previousToken = tokenRef.current;
    ++authEpoch.current;
    sensitiveCommandRetries.current.clear();
    sync.current.invalidate();
    mediaCache.current.clear();
    lastFullRefresh.current = 0;
    tokenRef.current = null;
    sessionUserId.current = null;
    try {
      clearSession(localStorage, sessionStorage, previousToken);
    } catch {
      /* Always clear the current view even if browser storage is unavailable. */
    }
    setSessionRecovery(false);
    setSessionUser(null);
    commit(emptyState());
    setPriceSync(emptyPriceSync);
  }, [commit, setSessionUser]);
  const refreshData = useCallback(
    (background = false) => {
      const refreshToken = tokenRef.current;
      const refreshEpoch = authEpoch.current;
      if (mode === "live" && !refreshToken) return Promise.resolve();
      const kind = mode === "live" ? refreshKind(background, userRef.current?.role, lastFullRefresh.current) : "full";
      return sync.current.refresh(async ({ canApply, sessionActive }) => {
        if (!canApply()) return;
        setPriceSync((previous) => ({ ...previous, refreshing: true }));
        try {
          let next: State;
          let full = kind === "full";
          if (mode === "demo") {
            const stored = localStorage.getItem(STORAGE_KEY);
            const parsed: unknown = stored
              ? JSON.parse(stored)
              : stateRef.current;
            if (!isState(parsed)) throw new Error("Data demo tidak valid.");
            next = { ...parsed, users: withUsernames(parsed.users) };
          } else if (kind === "prices") {
            next = stateRef.current;
            for (let page=0; ; page++) {
              const cursor = next.price_cursor;
              const path = validPriceCursor(cursor) ? `/sync/prices?since=${cursor}` : "/sync/prices";
              const snapshot = await request<PriceSyncResponse>(path, refreshToken);
              if (!isPriceSyncResponse(snapshot)) throw new Error("Data harga belum dapat dibaca. Coba muat kembali.");
              if (!canApply() || tokenRef.current !== refreshToken || authEpoch.current !== refreshEpoch) return;
              if (snapshot.user.id !== sessionUserId.current) throw new Error("Data akun tidak sesuai. Silakan muat ulang aplikasi.");
              const accessError = accountAccessError(snapshot.user);
              if (accessError) throw new ApiError(accessError, 401);
              if (snapshot.user.role !== userRef.current?.role || !!snapshot.user.can_check_stock !== !!userRef.current?.can_check_stock || (snapshot.more && page >= 7)) {
                next = await request<State>("/bootstrap?compact=1", refreshToken);
                full = true;
                if (!isState(next)) throw new Error("Struktur data API tidak sesuai.");
                break;
              }
              next = mergePriceSync(next, snapshot, sessionUserId.current!);
              if (!snapshot.more) break;
            }
          } else {
            next = await request<State>("/bootstrap?compact=1", refreshToken);
            if (!isState(next))
              throw new Error("Struktur data API tidak sesuai.");
          }
          if (
            !canApply() ||
            tokenRef.current !== refreshToken ||
            authEpoch.current !== refreshEpoch
          )
            return;
          if (mode === "live") {
            const restoredUser = next.users.find(
              (u) => u.id === sessionUserId.current && !accountAccessError(u),
            );
            if (!restoredUser)
              throw new Error(
                "Data akun belum dapat dimuat. Silakan coba kembali.",
              );
            setSessionUser(restoredUser);
            setSessionRecovery(false);
            setPriceSync((previous) => ({ ...previous, refreshing: false }));
          }
          commit(next);
          if (full) lastFullRefresh.current = Date.now();
          if (!background) setError(null);
        } catch (cause) {
          if (
            !canApply() ||
            tokenRef.current !== refreshToken ||
            authEpoch.current !== refreshEpoch
          )
            return;
          const message =
            cause instanceof Error ? cause.message : "Gagal memperbarui harga.";
          if (isExpiredSession(cause)) {
            invalidateSession();
            setError(message);
          } else {
            setPriceSync((previous) => ({ ...previous, error: message }));
            if (!background) setError(message);
          }
          throw cause;
        } finally {
          if (sessionActive())
            setPriceSync((previous) => ({ ...previous, refreshing: false }));
        }
      }, kind);
    },
    [commit, invalidateSession, setSessionUser],
  );
  const refresh = useCallback(() => refreshData(), [refreshData]);
  useEffect(() => {
    let mounted = true;
    const initEpoch = authEpoch.current;
    async function init() {
      try {
        if (mode === "demo") {
          const next = await withDemoWriteLock(() => {
            const stored = localStorage.getItem(STORAGE_KEY);
            if (stored) {
              try {
                const parsed: unknown = JSON.parse(stored);
                if (isState(parsed)) {
                  const users = withUsernames(parsed.users);
                  if (users === parsed.users) return parsed;
                  const upgraded = { ...parsed, users };
                  localStorage.setItem(STORAGE_KEY, JSON.stringify(upgraded));
                  return upgraded;
                }
              } catch {
                /* Rebuild damaged demo data only; real data never falls back. */
              }
            }
            const seeded = createDemoState();
            localStorage.setItem(STORAGE_KEY, JSON.stringify(seeded));
            return seeded;
          });
          if (!mounted || initEpoch !== authEpoch.current) return;
          const storedUser =
            localStorage.getItem(DEMO_USER_KEY) ??
            sessionStorage.getItem(DEMO_USER_KEY);
          if (storedUser) localStorage.setItem(DEMO_USER_KEY, storedUser);
          sessionStorage.removeItem(DEMO_USER_KEY);
          const initialUser =
            storedUser === "logged-out"
              ? null
              : next.users.find(
                  (u) =>
                    u.id === (storedUser || "admin") && !accountAccessError(u),
                ) || null;
          if (mounted) {
            commit(next);
            setSessionUser(initialUser);
          }
        } else {
          const saved = restoreSession(localStorage, sessionStorage);
          tokenRef.current = saved?.token ?? null;
          sessionUserId.current = saved?.userId ?? null;
          if (saved) {
            setSessionRecovery(true);
            await refreshData();
          }
        }
      } catch (cause) {
        if (mounted && authEpoch.current === initEpoch) {
          setError(
            cause instanceof Error ? cause.message : "Gagal memuat aplikasi.",
          );
        }
      } finally {
        if (mounted) setLoading(false);
      }
    }
    void init();
    const onStorage = (event: StorageEvent) => {
      if (mode === "demo" && event.key === STORAGE_KEY)
        void refresh().catch(() => {});
      if (
        mode === "demo" &&
        (event.key === DEMO_USER_KEY || event.key === null)
      ) {
        ++authEpoch.current;
        sync.current.invalidate();
        mediaCache.current.clear();
        lastFullRefresh.current = 0;
        const id = localStorage.getItem(DEMO_USER_KEY);
        setSessionUser(
          stateRef.current.users.find(
            (u) => u.id === id && !accountAccessError(u),
          ) ?? null,
        );
      }
      if (
        mode === "live" &&
        (event.key === AUTH_SESSION_KEY || event.key === null)
      ) {
        // Read the current record: an older queued event must not undo a newer login.
        const saved = parseSession(localStorage.getItem(AUTH_SESSION_KEY));
        if (saved && saved.token === tokenRef.current) return;
        ++authEpoch.current;
        sync.current.invalidate();
        mediaCache.current.clear();
        lastFullRefresh.current = 0;
        tokenRef.current = saved?.token ?? null;
        sessionUserId.current = saved?.userId ?? null;
        setSessionUser(null);
        commit(emptyState());
        setPriceSync(emptyPriceSync);
        setSessionRecovery(!!saved);
        setError(null);
        setLoading(false);
        if (saved) void refreshData().catch(() => {});
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      mounted = false;
      ++authEpoch.current;
      sync.current.invalidate();
      window.removeEventListener("storage", onStorage);
    };
  }, [commit, refresh, refreshData, setSessionUser]);
  useEffect(() => {
    if (!user && !sessionRecovery) return;
    const update = () => {
      if (document.visibilityState === "visible")
        void refreshData(true).catch(() => {});
    };
    const offline = () => {
      if (mode === "live")
        setPriceSync((previous) => ({
          ...previous,
          error:
            "Koneksi terputus. Harga akan diperbarui setelah tersambung kembali.",
        }));
    };
    const interval = setInterval(
      update,
      refreshInterval(user?.role ?? "employee"),
    );
    document.addEventListener("visibilitychange", update);
    window.addEventListener("online", update);
    window.addEventListener("offline", offline);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("online", update);
      window.removeEventListener("offline", offline);
    };
  }, [refreshData, user?.id, user?.role, sessionRecovery]);

  const registrationStatus =
    useCallback(async (): Promise<RegistrationAvailability> => {
      // Registration has its own form state; a status fetch must never replace the form with the global loading screen.
      if (mode === "demo")
        return { first_admin_required: false, setup_enabled: false };
      return request<RegistrationAvailability>(
        "/auth/registration-status",
        null,
      );
    }, []);
  const register = useCallback(
    async (input: RegistrationInput): Promise<RegistrationResult> => {
      if (mode === "live")
        return request<RegistrationResult>("/auth/register", null, input);

      const email = input.email.trim().toLowerCase();
      const registrationEpoch = authEpoch.current;
      const hashedPassword = await passwordHash(email, input.password);
      return withDemoWriteLock(() => {
        if (authEpoch.current !== registrationEpoch) throw new Error("Sesi berubah. Silakan buka kembali pendaftaran.");
        const stored = localStorage.getItem(STORAGE_KEY);
        const source = stored ? (JSON.parse(stored) as State) : stateRef.current;
        const registration = registerDemoEmployee(source, input);
        const credentials = parseDemoCredentials(localStorage.getItem(DEMO_AUTH_KEY));
        credentials[email] = hashedPassword;
        persistDemoData(localStorage, STORAGE_KEY, registration.state, DEMO_AUTH_KEY, credentials);
        commit(registration.state);
        return registration.result;
      });
    },
    [commit],
  );

  const login = useCallback(
    async (identifier: string, password: string) => {
      sensitiveCommandRetries.current.clear();
      const loginEpoch = ++authEpoch.current;
      sync.current.invalidate();
      setError(null);
      setLoading(true);
      try {
        if (mode === "demo") {
          const stored = localStorage.getItem(STORAGE_KEY);
          const source = stored
            ? (JSON.parse(stored) as State)
            : stateRef.current;
          const credentialJson = localStorage.getItem(DEMO_AUTH_KEY);
          const found = await demoLoginUser({
            users: source.users,
            credentials: parseDemoCredentials(credentialJson),
            identifier, password,
            seedPassword: DEMO_PASSWORD,
            seedUserIds: ["admin", "emp-1", "emp-2", "emp-3"],
            hashPassword: passwordHash,
          });
          if (authEpoch.current !== loginEpoch) return;
          if (localStorage.getItem(STORAGE_KEY) !== stored || localStorage.getItem(DEMO_AUTH_KEY) !== credentialJson || (!stored && stateRef.current !== source))
            throw new Error("Data akun berubah. Silakan masuk kembali.");
          if (authEpoch.current !== loginEpoch) return;
          localStorage.setItem(DEMO_USER_KEY, found.id);
          sessionStorage.removeItem(DEMO_USER_KEY);
          commit({ ...source, users: withUsernames(source.users) });
          setSessionUser(found);
        } else {
          const result = await request<{ token: string; user: User }>(
            "/auth/login",
            null,
            { identifier: identifier.trim(), password, response_mode: "compact" },
          );
          if (authEpoch.current !== loginEpoch) {
            void request("/auth/logout", result.token, {}).catch(() => {});
            return;
          }
          try {
            saveSession(localStorage, {
              token: result.token,
              userId: result.user.id,
            });
          } catch (cause) {
            void request("/auth/logout", result.token, {}).catch(() => {});
            throw cause;
          }
          mediaCache.current.clear();
          lastFullRefresh.current = 0;
          tokenRef.current = result.token;
          sessionUserId.current = result.user.id;
          setSessionRecovery(true);
          // Persist credentials before bootstrap, so a temporary outage does not lose a successful login.
          await refreshData();
        }
      } catch (cause) {
        if (authEpoch.current === loginEpoch)
          setError(cause instanceof Error ? cause.message : "Gagal masuk.");
        throw cause;
      } finally {
        if (authEpoch.current === loginEpoch || !tokenRef.current)
          setLoading(false);
      }
    },
    [commit, refreshData, setSessionUser],
  );
  const logout = useCallback(async () => {
    const token = tokenRef.current;
    const closingUser = userRef.current?.id;
    // The server must remove this session's native push bindings before another
    // employee takes over the device, even if the HTTP request needs a retry.
    const native = mode === "live" && token && nativePlatform();
    if (native) {
      try { await request("/auth/logout", token, {}); }
      catch (cause) {
        if (!isExpiredSession(cause)) throw new Error("Sambungkan HP ke internet agar bisa keluar dan menghentikan notifikasi akun ini.");
      }
      if (tokenRef.current !== token) return;
      if (native === "android") await deviceRequest(native, "unbound").catch(() => {});
      if (tokenRef.current !== token) return;
    }
    invalidateSession();
    setError(null);
    setLoading(false);
    if (mode === "demo") {
      localStorage.setItem(DEMO_USER_KEY, "logged-out");
      sessionStorage.removeItem(DEMO_USER_KEY);
    } else {
      // The server revokes every push binding belonging to this token; it must
      // not wait for a browser's subscription API, which can stall offline.
      const revoke = token && !native
        ? request("/auth/logout", token, {}).catch(() => {
            /* Local credentials are removed even if the network is unavailable. */
          })
        : Promise.resolve();
      await Promise.all([revoke, detachBrowserPush(closingUser)]);
    }
  }, [invalidateSession]);
  const pushRequest = useCallback(
    async <T,>(
      action: PushRoute,
      body?: unknown,
      expectedUserId?: string,
    ): Promise<T> => {
      if (mode !== "live" || !tokenRef.current || !userRef.current)
        throw new Error(
          "Masuk ke akun TernaKu untuk mengaktifkan notifikasi HP.",
        );
      const token = tokenRef.current;
      const userId = userRef.current.id;
      if (expectedUserId && userId !== expectedUserId)
        throw new Error(
          "Akun berubah. Buka kembali pengaturan notifikasi pada akun Anda.",
        );
      let result: T;
      try {
        result = await request<T>(`/push/${action}`, token, body);
      } catch (cause) {
        if (tokenRef.current === token && isExpiredSession(cause))
          invalidateSession();
        throw cause;
      }
      if (tokenRef.current !== token || userRef.current?.id !== userId)
        throw new Error(
          "Akun berubah. Buka kembali pengaturan notifikasi pada akun Anda.",
        );
      return result;
    },
    [invalidateSession],
  );
  const teamActivity = useCallback(async (from: string, to: string, signal?: AbortSignal): Promise<TeamActivity> => {
    if (!userRef.current) throw new Error("Masuk dulu untuk melihat catatan tim.");
    if (mode === "demo") return demoTeamActivity(stateRef.current, from, to);
    const token = tokenRef.current;
    if (!token) throw new Error("Masuk dulu untuk melihat catatan tim.");
    const epoch = authEpoch.current;
    const currentSession = () => tokenRef.current === token && authEpoch.current === epoch;
    const params = new URLSearchParams({ from, to });
    try {
      const data = await request<TeamActivity>(`/team/activity?${params}`, token, undefined, undefined, signal);
      if (!currentSession()) throw new Error("Akun berubah. Buka kembali catatan tim.");
      if (!Array.isArray(data?.productions) || !Array.isArray(data?.sales) || !Array.isArray(data?.owners))
        throw new Error("Catatan tim belum dapat dibuka. Coba lagi.");
      return data;
    } catch (cause) {
      if (currentSession() && isExpiredSession(cause)) invalidateSession();
      throw cause;
    }
  }, [invalidateSession]);
  const command = useCallback(
    async (action: string, payload: CommandPayload, requestId?: string): Promise<State> => {
      const currentUser = userRef.current;
      if (!currentUser) throw new Error("Silakan masuk terlebih dahulu.");
      if (requestId !== undefined && !/^[A-Za-z0-9_-]{8,80}$/.test(requestId))
        throw new ApiError("ID percobaan penyimpanan tidak valid.", 400);
      const sessionToken = tokenRef.current;
      const sensitiveCommand = action === "user.create" || action === "profile.password" || (action === "user.update" && (Object.hasOwn(payload,"password") || Object.hasOwn(payload,"password_confirmation")));
      const commandEpoch = authEpoch.current;
      const sessionUnchanged = () => tokenRef.current === sessionToken && userRef.current?.id === currentUser.id && userRef.current?.role === currentUser.role && authEpoch.current === commandEpoch;
      let release: (() => void) | undefined;
      if (mode === "live") {
        const previous = liveCommandTail.current;
        liveCommandTail.current = new Promise<void>(resolve => { release = resolve; });
        await previous;
        if (!sessionUnchanged()) { release?.(); throw new Error("Sesi berubah. Silakan masuk kembali."); }
      }
      const finishMutation = sync.current.beginMutation();
      try {
        let next: State;
        let receiptOnly = false;
        let commandResult: State["command_result"];
        if (mode === "demo") {
          // Hash before taking the cross-tab lock to keep other saves responsive.
          const createdPassword = action === "user.create" ? await passwordHash(String(payload.email).trim().toLowerCase(), String(payload.password)) : undefined;
          const changingPassword = action === "profile.password" || (action === "user.update" && (Object.hasOwn(payload,"password") || Object.hasOwn(payload,"password_confirmation")));
          const authBefore = changingPassword ? localStorage.getItem(DEMO_AUTH_KEY) : null;
          const passwordSourceRaw = changingPassword ? localStorage.getItem(STORAGE_KEY) : null;
          const passwordSource = passwordSourceRaw ? JSON.parse(passwordSourceRaw) as State : stateRef.current;
          const passwordTarget = changingPassword ? passwordSource.users.find(member => member.id === (action === "profile.password" ? currentUser.id : payload.id)) : undefined;
          if (action === "profile.password" && passwordTarget && !await demoPasswordMatches(parseDemoCredentials(authBefore),passwordTarget.email,String(payload.current_password),["admin","emp-1","emp-2","emp-3"].includes(passwordTarget.id) ? DEMO_PASSWORD : null,passwordHash))
            throw new ApiError("Kata sandi saat ini tidak sesuai.",422);
          const passwordEmail = passwordTarget ? String(action === "user.update" && Object.hasOwn(payload,"email") ? payload.email : passwordTarget.email).trim().toLowerCase() : "";
          const changedHash = changingPassword && passwordTarget ? await passwordHash(passwordEmail, String(action === "profile.password" ? payload.new_password : payload.password)) : undefined;
          const attempt = requestId && (action === "sale.create" || action === "production.create" || action === "stock.reconcile")
            ? { request_id: requestId, fingerprint: await digest(JSON.stringify({ action, payload })) } : undefined;
          const saved = await withDemoWriteLock(() => {
            if (!sessionUnchanged() || (localStorage.getItem(DEMO_USER_KEY) ?? "admin") !== currentUser.id)
              throw new ApiError("Sesi berubah. Silakan masuk kembali.", 403);
            const stored = localStorage.getItem(STORAGE_KEY);
            const source = stored ? JSON.parse(stored) as State : stateRef.current;
            if (changingPassword && (stored !== passwordSourceRaw || localStorage.getItem(DEMO_AUTH_KEY) !== authBefore))
              throw new ApiError("Data akun berubah. Silakan coba kembali.",409);
            const applied = applyDemoWrite(source, currentUser.id, action, payload, attempt);
            if (applied.state === source) return applied;
            let credentials: DemoCredentials | undefined;
            if (createdPassword !== undefined) {
              credentials = parseDemoCredentials(localStorage.getItem(DEMO_AUTH_KEY));
              const email = String(payload.email).trim().toLowerCase();
              credentials[email] = createdPassword;
            } else if (action === "user.update" && Object.hasOwn(payload, "email")) {
              const previous = source.users.find((member) => member.id === payload.id)!;
              const updated = applied.state.users.find((member) => member.id === previous.id)!;
              credentials = renameDemoCredential(parseDemoCredentials(localStorage.getItem(DEMO_AUTH_KEY)), previous.email, updated.email);
            }
            if (changedHash !== undefined) {
              credentials ??= parseDemoCredentials(localStorage.getItem(DEMO_AUTH_KEY));
              credentials[passwordEmail] = changedHash;
            }
            persistDemoData(localStorage, STORAGE_KEY, applied.state, DEMO_AUTH_KEY, credentials);
            return applied;
          });
          next = saved.state;
          commandResult = saved.result;
        } else {
          // A persisted sale owns its UUID alongside its exact payload, so a
          // reload between confirmation and local cleanup cannot create a new sale.
          // Other commands keep the existing fingerprint-based retry map.
          const fingerprint =
            requestId === undefined
              ? `${currentUser.id}:${await digest(JSON.stringify({ action, payload }))}`
              : null;
          let request_id = requestId;
          if (fingerprint) request_id = rememberCommandRequest(fingerprint,sensitiveCommand,sensitiveCommandRetries.current,sessionStorage,RETRY_KEY,() => crypto.randomUUID());
          if (!sessionUnchanged())
            throw new Error("Sesi berubah. Silakan masuk kembali.");
          const wireCommand = {
            action,
            payload,
            request_id,
            response_mode: "compact",
            ...(action === "sale.create" ? { receipt_for_role: currentUser.role } : {}),
          };
          const response = await request<unknown>("/commands", sessionToken, wireCommand, supportsPhotoForm ? commandPhotoForm(wireCommand) : undefined);
          if (!sessionUnchanged()) throw new Error("Sesi berubah. Buka kembali riwayat setelah masuk.");
          if (action === "sale.create" && isReceiptDelta(response, currentUser.id, request_id)) {
            next = mergeReceiptDelta(stateRef.current, response);
            receiptOnly = true;
          } else if (isState(response)) next = response; // Compatible with servers before receipt deltas.
          else {
            const identity = action === "sale.create" ? legacyReceiptIdentity(response, currentUser.id, request_id) : null;
            if (!identity) throw new Error("Struktur data API tidak sesuai.");
            const full = await request<unknown>("/bootstrap?compact=1", sessionToken);
            if (!sessionUnchanged()) throw new Error("Sesi berubah. Buka kembali riwayat setelah masuk.");
            if (!isState(full) || !full.sales.some(s => s.id === identity.record_id && s.user_id === currentUser.id))
              throw new Error("Penjualan sudah diterima, tetapi nota belum dapat dimuat. Coba lagi dengan isian yang sama.");
            next = { ...normalizeFarmState(full), command_result: identity };
          }
          if (fingerprint && sensitiveCommand) sensitiveCommandRetries.current.delete(fingerprint);
          else if (fingerprint) {
            try {
              const remaining = readPendingRequestIds(
                sessionStorage.getItem(RETRY_KEY),
              );
              delete remaining[fingerprint];
              sessionStorage.setItem(RETRY_KEY, JSON.stringify(remaining));
            } catch {
              // The server confirmed this write. A local cleanup problem must not
              // turn that confirmation into another uncertain save; keep the old ID.
            }
          }
          commandResult = next.command_result;
        }
        if (!sessionUnchanged())
          throw new Error("Sesi berubah. Buka kembali riwayat setelah masuk untuk melihat hasil penyimpanan.");
        // Receipts consume the confirmed response directly. Do not keep a last
        // command result in general state where a later poll could make it stale.
        const state = { ...normalizeFarmState(next) };
        delete state.command_result;
        commit(state, !receiptOnly);
        if (!receiptOnly) lastFullRefresh.current = Date.now();
        setError(null);
        const confirmed = mode === "demo" ? visibleState(state, state.users.find(member => member.id === currentUser.id) || null) : state;
        return commandResult ? { ...confirmed, command_result: commandResult } : confirmed;
      } catch (cause) {
        if (sessionUnchanged()) {
          if (isExpiredSession(cause)) invalidateSession();
          setError(
            cause instanceof Error ? cause.message : "Data gagal disimpan.",
          );
        }
        throw cause;
      } finally {
        finishMutation();
        release?.();
      }
    },
    [commit, invalidateSession],
  );
  const loadMedia = useCallback(async (reference: MediaReference): Promise<Blob> => {
    const token = tokenRef.current;
    const epoch = authEpoch.current;
    if (!token || mode !== "live") throw new Error("Masuk kembali untuk melihat foto ini.");
    const currentSession = () => tokenRef.current === token && authEpoch.current === epoch;
    const blob = await mediaCache.current.load(reference, async () => {
      if (!currentSession()) throw new Error("Sesi berubah. Buka kembali foto setelah masuk.");
      try {
        const blob = await requestMedia(reference, token);
        if (!currentSession()) throw new Error("Sesi berubah. Buka kembali foto setelah masuk.");
        return blob;
      } catch (cause) {
        if (currentSession() && isExpiredSession(cause)) invalidateSession();
        throw cause;
      }
    });
    if (!currentSession()) throw new Error("Sesi berubah. Buka kembali foto setelah masuk.");
    return blob;
  }, [invalidateSession]);
  const state = useMemo(
    () => (mode === "demo" ? visibleState(allState, user) : allState),
    [allState, user],
  );
  return (
    <Context.Provider
      value={{
        state,
        user,
        mode,
        loading,
        sessionRecovery,
        error,
        priceSync,
        pushRequest,
        login,
        registrationStatus,
        register,
        logout,
        command,
        loadMedia,
        teamActivity,
        refresh,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useFarm(): FarmContextValue {
  const context = useContext(Context);
  if (!context)
    throw new Error("useFarm harus digunakan di dalam FarmProvider.");
  return context;
}
