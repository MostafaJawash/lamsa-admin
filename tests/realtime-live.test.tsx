import { cleanup, screen, waitFor, within, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearNewOrders } from "@/features/orders";
import { RealtimeConnection } from "@/features/realtime";
import { OrdersPage } from "@/pages/orders";
import { OrderDetailPage } from "@/pages/orders/order-detail-page";

import {
  mockBackend,
  renderRoutes,
  type Handlers,
} from "./support/backend-mock";
import { FakeSocket } from "./support/fake-socket";
import {
  deliveryMethods,
  emptyStats,
  governorates,
  orderDetail,
  orderSummary,
} from "./support/orders-fixtures";

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock("sonner", () => ({ toast }));

const ticket = {
  ticket: "tk",
  expires_in: 30,
  ws_path: "/api/v1/realtime/ws",
  max_connection_seconds: 900,
};

// "Server state" the REST mocks read, so a refetch returns what the event announced.
let summaries = [orderSummary({ id: 101 })];
let detail = orderDetail();

function handlers(extra: Handlers = {}): Handlers {
  return {
    "POST /realtime/ticket": () => ({ body: ticket }),
    "GET /admin/orders": () => ({
      body: {
        items: summaries,
        page: 1,
        page_size: 20,
        total: summaries.length,
      },
    }),
    "GET /admin/orders/stats": () => ({ body: emptyStats }),
    "GET /admin/delivery-methods": () => ({ body: deliveryMethods }),
    "GET /admin/orders/101": () => ({ body: detail }),
    "GET /governorates": () => ({ body: governorates }),
    ...extra,
  };
}

const withLive = (page: React.ReactNode) => (
  <>
    <RealtimeConnection />
    {page}
  </>
);
const listRoutes = [{ path: "/orders", element: withLive(<OrdersPage />) }];
const detailRoutes = [
  { path: "/orders/:id", element: withLive(<OrderDetailPage />) },
];

beforeEach(() => {
  vi.clearAllMocks();
  FakeSocket.reset();
  vi.stubGlobal("WebSocket", FakeSocket);
  summaries = [orderSummary({ id: 101 })];
  detail = orderDetail();
});
afterEach(() => {
  cleanup();
  clearNewOrders();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function connected() {
  await waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(0));
  act(() => FakeSocket.last.ready());
  return FakeSocket.last;
}

const tableRows = () =>
  within(screen.getByRole("table")).getAllByRole("row").slice(1);

describe("orders list, live", () => {
  it("connects to a ws URL built from the API base URL with the ticket", async () => {
    mockBackend(handlers());
    renderRoutes(listRoutes, "/orders");
    const socket = await connected();
    expect(socket.url).toBe("ws://127.0.0.1:8000/api/v1/realtime/ws?ticket=tk");
  });

  it("a new order appears at the top (newest first) with a highlight, no refresh", async () => {
    mockBackend(handlers());
    renderRoutes(listRoutes, "/orders");
    await screen.findByText("#101");
    const socket = await connected();
    expect(screen.queryByTestId("new-order-badge")).not.toBeInTheDocument();

    summaries = [
      orderSummary({
        id: 102,
        customer_name: "سلمى الخطيب",
        created_at: "2026-11-01T12:00:00Z",
      }),
      ...summaries,
    ];
    act(() =>
      socket.send("order.created", {
        order_id: 102,
        status: "pending",
        status_label: "تم استلام طلبك",
        created_at: "2026-11-01T12:00:00Z",
        customer_name: "سلمى الخطيب",
        items_count: 2,
        delivery_method_name: "توصيل دمشق",
        is_pickup: false,
      }),
    );

    await screen.findByText("#102");
    const rows = tableRows();
    expect(rows).toHaveLength(2);
    expect(
      within(rows[0] as HTMLElement).getByText("#102"),
    ).toBeInTheDocument();
    // full details (name, phone, totals) came from REST, not from the thin event
    expect(
      within(rows[0] as HTMLElement).getByText("سلمى الخطيب"),
    ).toBeInTheDocument();
    expect(
      within(rows[0] as HTMLElement).getByTestId("new-order-badge"),
    ).toHaveTextContent("جديد");
    expect(rows[0]).toHaveClass("bg-brand-soft");
    expect(
      within(rows[1] as HTMLElement).queryByTestId("new-order-badge"),
    ).not.toBeInTheDocument();
    expect(toast.info).toHaveBeenCalledWith(
      "طلب جديد #102",
      expect.objectContaining({ description: "سلمى الخطيب" }),
    );
  });

  it("a status change updates that row's badge live", async () => {
    mockBackend(handlers());
    renderRoutes(listRoutes, "/orders");
    const row = (await screen.findByText("#101")).closest("tr") as HTMLElement;
    expect(within(row).getByText("تم استلام طلبك")).toBeInTheDocument();
    const socket = await connected();

    summaries = [
      orderSummary({
        id: 101,
        status: "preparing",
        status_label: "قيد التجهيز",
      }),
    ];
    act(() =>
      socket.send("order.status_changed", {
        order_id: 101,
        from_status: "pending",
        to_status: "preparing",
        status_label: "قيد التجهيز",
        changed_at: "2026-11-01T11:00:00Z",
        changed_by_user_id: 3,
        is_pickup: false,
        cancelled_by: null,
      }),
    );
    await waitFor(() =>
      expect(within(row).getByText("قيد التجهيز")).toBeInTheDocument(),
    );
    expect(row.querySelector("[data-status]")).toHaveAttribute(
      "data-status",
      "preparing",
    );
  });

  it("shows the new status immediately, before the refetch answers", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    mockBackend(handlers());
    const view = renderRoutes(listRoutes, "/orders");
    const row = (await screen.findByText("#101")).closest("tr") as HTMLElement;
    const socket = await connected();
    // make the next list request hang so only the optimistic patch can explain the change
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (req: Request) => {
      if (new URL(req.url).pathname.endsWith("/admin/orders")) await gate;
      return realFetch(req);
    });
    act(() =>
      socket.send("order.status_changed", {
        order_id: 101,
        to_status: "shipped",
        status_label: "تم الشحن",
      }),
    );
    await waitFor(() =>
      expect(within(row).getByText("تم الشحن")).toBeInTheDocument(),
    );
    release();
    view.unmount();
  });
});

describe("order detail, live", () => {
  it("admin A sees admin B's status change without doing anything", async () => {
    mockBackend(handlers());
    renderRoutes(detailRoutes, "/orders/101");
    await screen.findByRole("heading", { level: 1, name: /الطلب/ });
    const badge = () =>
      document.querySelector("h1 + [data-status]") as HTMLElement;
    expect(badge()).toHaveAttribute("data-status", "pending");
    const socket = await connected();

    detail = orderDetail({ status: "preparing", status_label: "قيد التجهيز" });
    act(() =>
      socket.send("order.status_changed", {
        order_id: 101,
        from_status: "pending",
        to_status: "preparing",
        status_label: "قيد التجهيز",
        changed_by_user_id: 9,
        is_pickup: false,
        cancelled_by: null,
      }),
    );
    await waitFor(() =>
      expect(badge()).toHaveAttribute("data-status", "preparing"),
    );
    expect(badge()).toHaveTextContent("قيد التجهيز");
  });

  it("a cancellation shows as cancelled", async () => {
    mockBackend(handlers());
    renderRoutes(detailRoutes, "/orders/101");
    await screen.findByRole("heading", { level: 1, name: /الطلب/ });
    const socket = await connected();
    detail = orderDetail({ status: "cancelled", status_label: "ملغى" });
    act(() =>
      socket.send("order.status_changed", {
        order_id: 101,
        to_status: "cancelled",
        status_label: "ملغى",
        cancelled_by: "customer",
      }),
    );
    await waitFor(() =>
      expect(document.querySelector("h1 + [data-status]")).toHaveAttribute(
        "data-status",
        "cancelled",
      ),
    );
  });

  it("ignores a change to a different order", async () => {
    mockBackend(handlers());
    renderRoutes(detailRoutes, "/orders/101");
    await screen.findByRole("heading", { level: 1, name: /الطلب/ });
    const socket = await connected();
    act(() =>
      socket.send("order.status_changed", {
        order_id: 555,
        to_status: "shipped",
        status_label: "تم الشحن",
      }),
    );
    expect(document.querySelector("h1 + [data-status]")).toHaveAttribute(
      "data-status",
      "pending",
    );
  });
});

describe("refetching what is on screen", () => {
  const listCalls = (calls: { path: string }[]) =>
    calls.filter((c) => c.path === "/admin/orders").length;

  it("a resync message refetches the open list", async () => {
    const calls = mockBackend(handlers());
    renderRoutes(listRoutes, "/orders");
    await screen.findByText("#101");
    const socket = await connected();
    const before = listCalls(calls);
    act(() => socket.send("resync", { reason: "feed_gap" }));
    await waitFor(() => expect(listCalls(calls)).toBe(before + 1));
  });

  it("a 4001 reconnect fetches a new ticket, reconnects, and refetches the open order", async () => {
    const calls = mockBackend(handlers());
    renderRoutes(detailRoutes, "/orders/101");
    await screen.findByRole("heading", { level: 1, name: /الطلب/ });
    const first = await connected();
    const detailCalls = () =>
      calls.filter((c) => c.path === "/admin/orders/101").length;
    const before = detailCalls();

    act(() => first.serverClose(4001));
    await waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
    expect(calls.filter((c) => c.path === "/realtime/ticket")).toHaveLength(2);
    act(() => FakeSocket.last.ready());
    await waitFor(() => expect(detailCalls()).toBe(before + 1));
  });

  it("after a dropped connection (1013) it backs off, reconnects and refetches", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0); // shortest jitter: 500ms
    const calls = mockBackend(handlers());
    renderRoutes(listRoutes, "/orders");
    await screen.findByText("#101");
    const first = await connected();
    const before = listCalls(calls);
    act(() => first.serverClose(1013));
    expect(FakeSocket.instances).toHaveLength(1);
    await waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
    act(() => FakeSocket.last.ready());
    await waitFor(() => expect(listCalls(calls)).toBe(before + 1));
  });
});

describe("resilience", () => {
  it("the list works as before when the realtime feature is disabled (ticket 404)", async () => {
    const calls = mockBackend(
      handlers({ "POST /realtime/ticket": () => ({ status: 404 }) }),
    );
    renderRoutes(listRoutes, "/orders");
    expect(await screen.findByText("#101")).toBeInTheDocument();
    await waitFor(() =>
      expect(calls.some((c) => c.path === "/realtime/ticket")).toBe(true),
    );
    expect(FakeSocket.instances).toHaveLength(0);
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("the detail page works when the socket never opens", async () => {
    mockBackend(handlers());
    renderRoutes(detailRoutes, "/orders/101");
    expect(await screen.findByText("رنا الأحمد")).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("unmounting (logout) closes the socket and stops reconnecting", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const calls = mockBackend(handlers());
    const view = renderRoutes(listRoutes, "/orders");
    const socket = await connected();
    view.unmount();
    expect(socket.closedByClient).toBe(1000);
    await new Promise((r) => setTimeout(r, 700));
    expect(calls.filter((c) => c.path === "/realtime/ticket")).toHaveLength(1);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("being evicted (4408) leaves the page working and does not reconnect", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(Math, "random").mockReturnValue(0);
    const calls = mockBackend(handlers());
    renderRoutes(listRoutes, "/orders");
    await screen.findByText("#101");
    const socket = await connected();
    act(() => socket.serverClose(4408));
    await new Promise((r) => setTimeout(r, 700));
    expect(calls.filter((c) => c.path === "/realtime/ticket")).toHaveLength(1);
    expect(screen.getByText("#101")).toBeInTheDocument();
  });
});
