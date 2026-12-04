import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BACKOFF_MAX_MS,
  RealtimeClient,
  backoffDelay,
  type RealtimeOptions,
} from "@/lib/realtime/client";
import type { TicketResponse } from "@/lib/realtime/types";

import { FakeSocket } from "./support/fake-socket";

const ticket = (n: number): TicketResponse => ({
  ticket: `t${n}`,
  expires_in: 30,
  ws_path: "/api/v1/realtime/ws",
  max_connection_seconds: 900,
});

function setup(over: Partial<RealtimeOptions> = {}) {
  let n = 0;
  const fetchTicket = vi.fn(async () => ticket(++n));
  const onMessage = vi.fn();
  const onResync = vi.fn();
  const onStopped = vi.fn();
  const client = new RealtimeClient({
    fetchTicket,
    buildUrl: (t) => `ws://x/ws?ticket=${t.ticket}`,
    onMessage,
    onResync,
    onStopped,
    createSocket: (url) => new FakeSocket(url),
    random: () => 1, // no jitter reduction: delay == the full step
    ...over,
  });
  return { client, fetchTicket, onMessage, onResync, onStopped };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.reset();
});
afterEach(() => vi.useRealTimers());

describe("backoffDelay", () => {
  it("doubles from 1s and caps at 30s", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 10].map((a) => backoffDelay(a, 1))).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000,
    ]);
  });
  it("keeps jitter between half and all of the step, never above 30s", () => {
    expect(backoffDelay(2, 0)).toBe(2000);
    expect(backoffDelay(2, 0.5)).toBe(3000);
    for (let attempt = 0; attempt < 12; attempt++)
      for (const r of [0, 0.3, 0.99, 1]) {
        const d = backoffDelay(attempt, r);
        expect(d).toBeLessThanOrEqual(BACKOFF_MAX_MS);
        expect(d).toBeGreaterThanOrEqual(
          Math.min(BACKOFF_MAX_MS, 1000 * 2 ** attempt) / 2,
        );
      }
  });
});

describe("connecting", () => {
  it("gets a ticket, opens the socket with it, and stays quiet on the first ready", async () => {
    const { client, fetchTicket, onResync } = setup();
    client.start();
    await flush();
    expect(fetchTicket).toHaveBeenCalledTimes(1);
    expect(FakeSocket.last.url).toBe("ws://x/ws?ticket=t1");
    FakeSocket.last.ready();
    expect(onResync).not.toHaveBeenCalled();
  });

  it("start() twice does not open a second connection", async () => {
    const { client, fetchTicket } = setup();
    client.start();
    client.start();
    await flush();
    expect(fetchTicket).toHaveBeenCalledTimes(1);
  });

  it("stop() closes the socket, cancels retries and ignores a ticket that arrives late", async () => {
    const { client, fetchTicket } = setup();
    client.start();
    await flush();
    const socket = FakeSocket.last;
    socket.ready();
    client.stop();
    expect(socket.closedByClient).toBe(1000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchTicket).toHaveBeenCalledTimes(1);

    // stop while the ticket request is still in flight
    let release!: (t: TicketResponse) => void;
    const slow = setup({
      fetchTicket: () => new Promise<TicketResponse>((r) => (release = r)),
    });
    const before = FakeSocket.instances.length;
    slow.client.start();
    slow.client.stop();
    release(ticket(9));
    await flush();
    expect(FakeSocket.instances).toHaveLength(before);
  });
});

describe("messages", () => {
  it("passes order events to onMessage", async () => {
    const { client, onMessage } = setup();
    client.start();
    await flush();
    FakeSocket.last.ready();
    FakeSocket.last.send("order.created", { order_id: 5 });
    FakeSocket.last.send("order.status_changed", { order_id: 5 });
    expect(onMessage.mock.calls.map(([m]) => m.type)).toEqual([
      "order.created",
      "order.status_changed",
    ]);
    expect(onMessage.mock.calls[0]?.[0].data).toEqual({ order_id: 5 });
  });

  it("ignores ping, connection.ready and reauth (they are not business events)", async () => {
    const { client, onMessage, onResync } = setup();
    client.start();
    await flush();
    FakeSocket.last.ready();
    FakeSocket.last.send("ping");
    FakeSocket.last.send("reauth", { reason: "max_lifetime" });
    expect(onMessage).not.toHaveBeenCalled();
    expect(onResync).not.toHaveBeenCalled();
  });

  it("resync asks the app to refetch", async () => {
    const { client, onMessage, onResync } = setup();
    client.start();
    await flush();
    FakeSocket.last.ready();
    FakeSocket.last.send("resync", { reason: "feed_gap" });
    expect(onResync).toHaveBeenCalledTimes(1);
    expect(onMessage).not.toHaveBeenCalled();
  });

  it("survives malformed frames", async () => {
    const { client, onMessage } = setup();
    client.start();
    await flush();
    FakeSocket.last.ready();
    FakeSocket.last.sendRaw("not json");
    FakeSocket.last.sendRaw("42");
    FakeSocket.last.sendRaw('{"no":"type"}');
    FakeSocket.last.sendRaw(new ArrayBuffer(2));
    expect(onMessage).not.toHaveBeenCalled();
    FakeSocket.last.send("order.created", { order_id: 1 });
    expect(onMessage).toHaveBeenCalledTimes(1);
  });
});

describe("close codes", () => {
  it("4001 (15-minute limit): reconnects immediately with a fresh ticket, then resyncs on ready", async () => {
    const { client, fetchTicket, onResync } = setup();
    client.start();
    await flush();
    FakeSocket.last.ready();
    FakeSocket.last.send("reauth", { reason: "max_lifetime" });
    FakeSocket.last.serverClose(4001);
    await flush();
    expect(fetchTicket).toHaveBeenCalledTimes(2);
    expect(FakeSocket.last.url).toBe("ws://x/ws?ticket=t2");
    expect(onResync).not.toHaveBeenCalled();
    FakeSocket.last.ready();
    expect(onResync).toHaveBeenCalledTimes(1);
  });

  it("4401 (bad ticket): retries once at once with a new ticket, then backs off if it keeps failing", async () => {
    const { client, fetchTicket } = setup();
    client.start();
    await flush();
    FakeSocket.last.serverClose(4401);
    await flush();
    expect(fetchTicket).toHaveBeenCalledTimes(2);
    FakeSocket.last.serverClose(4401);
    await flush();
    expect(fetchTicket).toHaveBeenCalledTimes(2); // now waiting out the backoff
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchTicket).toHaveBeenCalledTimes(3);
  });

  it("4403 (origin not allowed): never reconnects and reports it", async () => {
    const { client, fetchTicket, onStopped } = setup();
    client.start();
    await flush();
    FakeSocket.last.serverClose(4403);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchTicket).toHaveBeenCalledTimes(1);
    expect(onStopped).toHaveBeenCalledWith("forbidden_origin");
    expect(client.isRunning).toBe(false);
  });

  it("4408 (evicted by a 6th connection): does not auto-reconnect", async () => {
    const { client, fetchTicket, onStopped } = setup();
    client.start();
    await flush();
    FakeSocket.last.ready();
    FakeSocket.last.serverClose(4408);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchTicket).toHaveBeenCalledTimes(1);
    expect(onStopped).toHaveBeenCalledWith("evicted");
  });

  it("1013 (overloaded): exponential backoff with a fresh ticket each time, reset by a ready", async () => {
    const { client, fetchTicket, onResync } = setup();
    client.start();
    await flush();
    const expected = [1000, 2000, 4000];
    for (const delay of expected) {
      FakeSocket.last.serverClose(1013);
      await vi.advanceTimersByTimeAsync(delay - 1);
      const calls = fetchTicket.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchTicket.mock.calls.length).toBe(calls + 1);
    }
    expect(FakeSocket.last.url).toBe("ws://x/ws?ticket=t4");
    FakeSocket.last.ready();
    expect(onResync).toHaveBeenCalledTimes(1);
    // after a successful ready the next failure starts again at 1s
    FakeSocket.last.serverClose(1013);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchTicket).toHaveBeenCalledTimes(5);
  });

  it("an unexpected drop (1006) also backs off and reconnects", async () => {
    const { client, fetchTicket } = setup();
    client.start();
    await flush();
    FakeSocket.last.ready();
    FakeSocket.last.serverClose(1006);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchTicket).toHaveBeenCalledTimes(2);
  });

  it("applies jitter from the injected random source", async () => {
    const { client, fetchTicket } = setup({ random: () => 0 });
    client.start();
    await flush();
    FakeSocket.last.serverClose(1013);
    await vi.advanceTimersByTimeAsync(499);
    expect(fetchTicket).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchTicket).toHaveBeenCalledTimes(2);
  });
});

describe("when the backend feature is unavailable", () => {
  it("keeps retrying quietly with growing delays, and resyncs once it finally connects", async () => {
    let fail = true;
    let n = 0;
    const fetchTicket = vi.fn(async () => {
      if (fail) throw new Error("404");
      return ticket(++n);
    });
    const { client, onResync } = setup({ fetchTicket });
    client.start();
    await flush();
    expect(FakeSocket.instances).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchTicket).toHaveBeenCalledTimes(3);
    fail = false;
    await vi.advanceTimersByTimeAsync(4000);
    expect(FakeSocket.instances).toHaveLength(1);
    FakeSocket.last.ready();
    expect(onResync).toHaveBeenCalledTimes(1);
  });

  it("a socket constructor that throws is retried too", async () => {
    let boom = true;
    const { client, fetchTicket } = setup({
      createSocket: (url) => {
        if (boom) throw new Error("blocked");
        return new FakeSocket(url);
      },
    });
    client.start();
    await flush();
    boom = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchTicket).toHaveBeenCalledTimes(2);
    expect(FakeSocket.instances).toHaveLength(1);
  });
});
