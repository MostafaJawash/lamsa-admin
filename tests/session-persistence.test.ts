import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "lamsa_admin_rt";

type Role = "admin" | "customer";

function pair(refresh: string, role: Role = "admin") {
  return {
    access_token: `access-for-${refresh}`,
    refresh_token: refresh,
    expires_in: 900,
    refresh_expires_in: 5_184_000,
    user: { id: "u1", name: "Admin", role, must_change_password: false },
  };
}

type Call = { path: string; body: Record<string, unknown> };

/** Stubs fetch; `handler` answers each call. Returns the recorded calls. */
function stubBackend(
  handler: (call: Call) => Response | Promise<Response>,
): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: Request) => {
    const call: Call = {
      path: new URL(input.url).pathname.replace("/api/v1", ""),
      body: (await input.clone().json()) as Record<string, unknown>,
    };
    calls.push(call);
    return handler(call);
  });
  return calls;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const rejected = () =>
  json({ error: { code: "INVALID_REFRESH_TOKEN", message: "no" } }, 401);

/** A fresh module graph = a page reload; localStorage survives it, memory does not. */
async function freshPage() {
  vi.resetModules();
  return import("@/lib/auth/session");
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("persisted session", () => {
  it("stores only the refresh token after login, never the access token or user", async () => {
    stubBackend(() => json(pair("rt-1")));
    const session = await freshPage();
    await session.login("0933000000", "pw");

    expect(localStorage.getItem(KEY)).toBe("rt-1");
    expect(localStorage.length).toBe(1);
    const everything = JSON.stringify({ ...localStorage });
    expect(everything).not.toContain("access-for-rt-1");
    expect(everything).not.toContain("Admin");
    expect(JSON.stringify({ ...sessionStorage })).toBe("{}");
  });

  it("survives a simulated reload: the stored token yields a fresh session", async () => {
    localStorage.setItem(KEY, "rt-1");
    const calls = stubBackend(() => json(pair("rt-2")));
    const session = await freshPage();
    expect(session.getSessionState().status).toBe("anonymous");

    await session.initSession();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      path: "/auth/refresh",
      body: { refresh_token: "rt-1" },
    });
    expect(session.isAdminSession()).toBe(true);
    expect(session.getAccessToken()).toBe("access-for-rt-2");
    // single-use tokens rotate: the new one replaces the old in storage
    expect(localStorage.getItem(KEY)).toBe("rt-2");
  });

  it("restores once even when several callers initialise at the same time", async () => {
    localStorage.setItem(KEY, "rt-1");
    const calls = stubBackend(() => json(pair("rt-2")));
    const session = await freshPage();
    await Promise.all([session.initSession(), session.initSession()]);
    expect(calls).toHaveLength(1);
  });

  it("does nothing, and calls nothing, when no token is stored", async () => {
    const calls = stubBackend(() => json(pair("x")));
    const session = await freshPage();
    await session.initSession();
    expect(calls).toHaveLength(0);
    expect(session.getSessionState().status).toBe("anonymous");
  });
});

describe("logout", () => {
  it("clears the stored token completely and revokes it on the server", async () => {
    stubBackend(() => json(pair("rt-1")));
    const session = await freshPage();
    await session.login("0933000000", "pw");
    const calls = stubBackend(() => json({}));

    await session.logout();

    expect(localStorage.getItem(KEY)).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(session.getSessionState().status).toBe("anonymous");
    expect(session.getAccessToken()).toBeNull();
    expect(calls).toEqual([
      { path: "/auth/logout", body: { refresh_token: "rt-1" } },
    ]);

    // a reload afterwards has nothing to restore
    const reloaded = await freshPage();
    const after = stubBackend(() => json(pair("x")));
    await reloaded.initSession();
    expect(after).toHaveLength(0);
    expect(reloaded.getSessionState().status).toBe("anonymous");
  });

  it("clears storage even when the server revoke fails", async () => {
    stubBackend(() => json(pair("rt-1")));
    const session = await freshPage();
    await session.login("0933000000", "pw");
    stubBackend(() => {
      throw new TypeError("offline");
    });
    await session.logout();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(session.getSessionState().status).toBe("anonymous");
  });

  it("signs this tab out when another tab logs out (storage event)", async () => {
    stubBackend(() => json(pair("rt-1")));
    const session = await freshPage();
    await session.login("0933000000", "pw");

    localStorage.removeItem(KEY);
    window.dispatchEvent(
      new StorageEvent("storage", { key: KEY, newValue: null }),
    );

    expect(session.getSessionState().status).toBe("anonymous");
    expect(session.getAccessToken()).toBeNull();
  });
});

describe("invalid persisted token", () => {
  it("falls back to login, removes the token and shows the session-ended notice", async () => {
    localStorage.setItem(KEY, "stale");
    stubBackend(rejected);
    const session = await freshPage();
    await session.initSession();

    const state = session.getSessionState();
    expect(state.status).toBe("anonymous");
    expect(state.status === "anonymous" && state.notice).toBeTruthy();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(session.isAdminSession()).toBe(false);
  });

  it("a non-admin account behind the stored token is not restored and is removed", async () => {
    localStorage.setItem(KEY, "rt-1");
    stubBackend(() => json(pair("rt-2", "customer")));
    const session = await freshPage();
    await session.initSession();
    expect(session.isAdminSession()).toBe(false);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("keeps the token on a network failure so the next load can retry", async () => {
    localStorage.setItem(KEY, "rt-1");
    stubBackend(() => {
      throw new TypeError("offline");
    });
    const session = await freshPage();
    await session.initSession();
    expect(session.getSessionState().status).toBe("anonymous");
    expect(localStorage.getItem(KEY)).toBe("rt-1");
  });

  it("keeps the token on a 5xx answer", async () => {
    localStorage.setItem(KEY, "rt-1");
    stubBackend(() => json({ error: { code: "INTERNAL", message: "x" } }, 503));
    const session = await freshPage();
    await session.initSession();
    expect(localStorage.getItem(KEY)).toBe("rt-1");
    expect(session.getSessionState().status).toBe("anonymous");
  });
});

describe("refresh rotation", () => {
  it("re-reads the token from storage so it never replays one another tab rotated", async () => {
    stubBackend(() => json(pair("rt-1")));
    const session = await freshPage();
    await session.login("0933000000", "pw");

    localStorage.setItem(KEY, "rt-from-other-tab"); // another tab rotated it
    const calls = stubBackend(() => json(pair("rt-next")));
    await session.refreshSession();

    expect(calls[0]?.body).toEqual({ refresh_token: "rt-from-other-tab" });
    expect(localStorage.getItem(KEY)).toBe("rt-next");
  });

  it("works when localStorage is blocked: the session stays in memory", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    stubBackend(() => json(pair("rt-1")));
    const session = await freshPage();
    await session.login("0933000000", "pw");
    expect(session.isAdminSession()).toBe(true);
    vi.restoreAllMocks();
  });
});
