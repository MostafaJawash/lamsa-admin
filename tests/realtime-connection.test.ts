import { afterEach, describe, expect, it, vi } from "vitest";

import { buildSocketUrl, requestTicket } from "@/lib/realtime/connection";
import { login } from "@/lib/auth/session";

import { mockBackend } from "./support/backend-mock";

const reply = {
  ticket: "abc 123",
  expires_in: 30,
  ws_path: "/api/v1/realtime/ws",
  max_connection_seconds: 900,
};

afterEach(() => vi.unstubAllGlobals());

describe("buildSocketUrl", () => {
  it("swaps http for ws, keeps host and port, appends ws_path and the encoded ticket", () => {
    expect(buildSocketUrl(reply, "http://127.0.0.1:8000/api/v1")).toBe(
      "ws://127.0.0.1:8000/api/v1/realtime/ws?ticket=abc%20123",
    );
    expect(buildSocketUrl(reply, "https://api.lamsa.example/api/v1")).toBe(
      "wss://api.lamsa.example/api/v1/realtime/ws?ticket=abc%20123",
    );
  });
  it("refuses a ws_path that could send the ticket to another host", () => {
    for (const ws_path of ["//evil.example/ws", "evil.example", "http://evil"])
      expect(() => buildSocketUrl({ ...reply, ws_path })).toThrow();
  });
});

describe("requestTicket", () => {
  it("POSTs to /realtime/ticket and returns the ticket", async () => {
    const calls = mockBackend({
      "POST /realtime/ticket": () => ({ body: reply }),
    });
    await expect(requestTicket()).resolves.toEqual(reply);
    expect(calls[0]?.method).toBe("POST");
  });

  it("rejects a malformed reply", async () => {
    mockBackend({ "POST /realtime/ticket": () => ({ body: { nope: 1 } }) });
    await expect(requestTicket()).rejects.toThrow();
  });

  it("refreshes an expired access token first, then asks again with the new one", async () => {
    const pair = (access: string) => ({
      access_token: access,
      refresh_token: "r-" + access,
      expires_in: 900,
      user: { id: 1, role: "admin", must_change_password: false },
    });
    const auth: string[] = [];
    mockBackend({
      "POST /auth/login": () => ({ body: pair("old") }),
      "POST /auth/refresh": () => ({ body: pair("new") }),
      "POST /realtime/ticket": (request) => {
        const header = request.headers.get("Authorization") ?? "";
        auth.push(header);
        return header === "Bearer new"
          ? { body: reply }
          : {
              status: 401,
              body: { error: { code: "TOKEN_EXPIRED", message: "expired" } },
            };
      },
    });
    await login("0933000000", "pw");
    await expect(requestTicket()).resolves.toEqual(reply);
    expect(auth).toEqual(["Bearer old", "Bearer new"]);
  });
});
