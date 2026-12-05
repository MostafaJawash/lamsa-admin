import { bareApi, toApiError, unwrap } from "@/lib/api/base";
import type { components } from "@/lib/api/schema";
import { ApiError } from "@/lib/errors";
import { m } from "@/messages";

/**
 * Session with a persisted refresh token. The ACCESS token (and the user) live only in this
 * module's variables; the REFRESH token is also kept in localStorage so the admin stays
 * signed in across reloads and browser restarts until they log out (see README for the
 * XSS trade-off). `initSession()` turns the stored refresh token into a live session
 * before any protected route renders. Logout, a backend-rejected refresh and a non-admin
 * account all remove the stored token.
 *
 * Refresh tokens are single-use on the backend, so refreshes are single-flight: any number
 * of callers share one in-flight request, and a Web Lock serialises refreshes across tabs
 * (the token is re-read from storage once the lock is held, so a tab never replays a token
 * another tab just rotated). A timer refreshes shortly before the access token expires,
 * and `api` refreshes once and retries when a call returns TOKEN_EXPIRED.
 */

type TokenPair = components["schemas"]["TokenPair"];
export type SessionUser = TokenPair["user"];

export type SessionState =
  | { status: "anonymous"; notice: string | null }
  | { status: "authenticated"; user: SessionUser };

/** Refresh this long before the access token expires. */
const REFRESH_MARGIN_MS = 60_000;
const MIN_REFRESH_DELAY_MS = 5_000;

/** The only thing persisted: the refresh token. Never the access token or the user. */
export const REFRESH_TOKEN_STORAGE_KEY = "lamsa_admin_rt";
const REFRESH_LOCK_NAME = "lamsa_admin_refresh";

function readStoredToken(): string | null {
  try {
    return globalThis.localStorage?.getItem(REFRESH_TOKEN_STORAGE_KEY) || null;
  } catch {
    return null; // storage blocked: the session simply stays in-memory
  }
}

function writeStoredToken(token: string): void {
  try {
    globalThis.localStorage?.setItem(REFRESH_TOKEN_STORAGE_KEY, token);
  } catch {
    // quota or blocked storage: the session still works until the next reload
  }
}

function removeStoredToken(): void {
  try {
    globalThis.localStorage?.removeItem(REFRESH_TOKEN_STORAGE_KEY);
  } catch {
    // nothing more to do
  }
}

/** Runs `fn` under a cross-tab lock where the browser supports Web Locks. */
function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  return locks ? (locks.request(REFRESH_LOCK_NAME, fn) as Promise<T>) : fn();
}

let accessToken: string | null = null;
let refreshToken: string | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let inflightRefresh: Promise<boolean> | null = null;
let state: SessionState = { status: "anonymous", notice: null };
const listeners = new Set<() => void>();

function setState(next: SessionState): void {
  state = next;
  for (const listener of listeners) listener();
}

function clearTimer(): void {
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = null;
}

function scheduleRefresh(expiresInSeconds: number): void {
  clearTimer();
  const delay = Math.max(
    expiresInSeconds * 1000 - REFRESH_MARGIN_MS,
    MIN_REFRESH_DELAY_MS,
  );
  refreshTimer = setTimeout(() => {
    void refreshSession();
  }, delay);
}

function applyTokens(pair: TokenPair): void {
  accessToken = pair.access_token;
  refreshToken = pair.refresh_token;
  writeStoredToken(pair.refresh_token);
  scheduleRefresh(pair.expires_in);
  setState({ status: "authenticated", user: pair.user });
}

function clearTokens(notice: string | null): void {
  clearTimer();
  accessToken = null;
  refreshToken = null;
  removeStoredToken();
  setState({ status: "anonymous", notice });
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function getSessionState(): SessionState {
  return state;
}

export function isAdminSession(): boolean {
  return state.status === "authenticated" && state.user.role === "admin";
}

export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Best effort: ends the session on the server so a rejected or finished login leaves no live token. */
async function revokeOnServer(token: string): Promise<void> {
  try {
    await bareApi.POST("/auth/logout", { body: { refresh_token: token } });
  } catch {
    // The local session is cleared either way; the token expires on its own.
  }
}

/**
 * Phone + password login. Only `role === 'admin'` gets a session: for any other account the
 * just-issued session is revoked on the server and a clear Arabic error is thrown.
 */
export async function login(
  phone: string,
  password: string,
): Promise<SessionUser> {
  const pair = await unwrap(
    bareApi.POST("/auth/login", {
      body: { phone, password, device_name: m.app.adminTitle },
    }),
  );
  if (pair.user.role !== "admin") {
    await revokeOnServer(pair.refresh_token);
    throw new ApiError(403, "ADMIN_ONLY", m.auth.notAdmin);
  }
  applyTokens(pair);
  return pair.user;
}

export async function logout(): Promise<void> {
  // Storage holds the newest token (another tab may have rotated it); revoke that one.
  const token = readStoredToken() ?? refreshToken;
  removeStoredToken(); // first, synchronously: nothing can restore the session after this
  clearTokens(null);
  if (token) await revokeOnServer(token);
}

async function doRefresh(): Promise<boolean> {
  return withRefreshLock(refreshOnce);
}

async function refreshOnce(): Promise<boolean> {
  // Inside the lock: prefer the stored token, which another tab may have rotated meanwhile.
  const token = readStoredToken() ?? refreshToken;
  if (!token) return false;
  try {
    const { data, error, response } = await bareApi.POST("/auth/refresh", {
      body: { refresh_token: token },
    });
    if (!response.ok || !data) {
      const apiError = toApiError(response, error);
      // A network blip must not end the session; the next call retries. Anything the
      // backend answered (invalid, reused, expired, disabled) does.
      if (apiError.status === 0 || apiError.status >= 500) return false;
      clearTokens(m.auth.sessionEnded);
      return false;
    }
    if (data.user.role !== "admin") {
      clearTokens(m.auth.notAdmin);
      return false;
    }
    applyTokens(data);
    return true;
  } catch {
    // Network failure or timeout: keep the session (and the stored token), try again soon.
    if (state.status === "authenticated") scheduleRefresh(0);
    return false;
  }
}

/** Single-flight refresh. Resolves true when a new access token is in place. */
export function refreshSession(): Promise<boolean> {
  inflightRefresh ??= doRefresh().finally(() => {
    inflightRefresh = null;
  });
  return inflightRefresh;
}

let initPromise: Promise<void> | null = null;

/**
 * Restores the session from the persisted refresh token, once per page load. Resolves when
 * the attempt has finished, whatever its outcome: afterwards `getSessionState()` is either
 * authenticated or anonymous. A rejected token is removed (with the "session ended" notice);
 * on a network failure the token is kept so the next load can retry.
 */
export function initSession(): Promise<void> {
  initPromise ??= (async () => {
    if (state.status === "authenticated" || !readStoredToken()) return;
    await refreshSession();
  })();
  return initPromise;
}

// Logout (or a rejected refresh) in another tab removes the shared token: follow it.
globalThis.addEventListener?.("storage", (event) => {
  const removed =
    event.key === null ||
    (event.key === REFRESH_TOKEN_STORAGE_KEY && event.newValue === null);
  if (removed && state.status === "authenticated") clearTokens(null);
});
