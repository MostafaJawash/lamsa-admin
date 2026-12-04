import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyMessage, resyncOrders } from "@/features/realtime";
import { clearNewOrders } from "@/features/orders";
import type { OrderDetail, OrderSummary } from "@/features/orders";
import { DEFAULT_PARAMS } from "@/features/orders";
import { orderDetail, orderSummary } from "./support/orders-fixtures";

const listKey = ["orders", "list", DEFAULT_PARAMS] as const;
const page = (items: OrderSummary[]) => ({
  items,
  page: 1,
  page_size: 20,
  total: items.length,
});

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient();
  client.setQueryData(
    listKey,
    page([orderSummary({ id: 101 }), orderSummary({ id: 102 })]),
  );
  client.setQueryData(["orders", "detail", 101], orderDetail());
  client.setQueryData(["orders", "detail", 102], orderDetail({ id: 102 }));
});
afterEach(() => {
  clearNewOrders();
  client.clear();
});

const changed = (data: Record<string, unknown>) => ({
  type: "order.status_changed",
  data: {
    order_id: 101,
    from_status: "pending",
    to_status: "preparing",
    status_label: "قيد التجهيز",
    changed_at: "2026-11-01T11:00:00Z",
    changed_by_user_id: 3,
    is_pickup: false,
    cancelled_by: null,
    ...data,
  },
});

const rows = () =>
  (client.getQueryData(listKey) as ReturnType<typeof page>).items;
const detail = (id: number) =>
  client.getQueryData(["orders", "detail", id]) as OrderDetail;

describe("order.status_changed", () => {
  it("patches status and the payload's status_label in the cached list row only for that order", () => {
    applyMessage(client, changed({}));
    expect(rows()[0]).toMatchObject({
      id: 101,
      status: "preparing",
      status_label: "قيد التجهيز",
    });
    expect(rows()[1]).toMatchObject({ id: 102, status: "pending" });
    // everything REST-only is left alone
    expect(rows()[0]?.customer_phone).toBe("+963933123456");
    expect(rows()[0]?.totals).toHaveLength(2);
  });

  it("patches the cached detail of that order", () => {
    applyMessage(
      client,
      changed({
        status_label: "جاهز للاستلام",
        to_status: "ready_for_pickup",
        is_pickup: true,
      }),
    );
    expect(detail(101)).toMatchObject({
      status: "ready_for_pickup",
      status_label: "جاهز للاستلام",
    });
    expect(detail(102).status).toBe("pending");
  });

  it("a cancellation is to_status cancelled", () => {
    applyMessage(
      client,
      changed({
        to_status: "cancelled",
        status_label: "ملغى",
        cancelled_by: "customer",
      }),
    );
    expect(rows()[0]).toMatchObject({
      status: "cancelled",
      status_label: "ملغى",
    });
    expect(detail(101).status).toBe("cancelled");
  });

  it("falls back to the local Arabic label only if status_label is missing", () => {
    applyMessage(
      client,
      changed({ status_label: undefined, to_status: "shipped" }),
    );
    expect(rows()[0]).toMatchObject({
      status: "shipped",
      status_label: "تم الشحن",
    });
  });

  it("marks lists, stats and the detail stale so REST reconciles history and next steps", () => {
    client.setQueryData(["orders", "stats"], {});
    applyMessage(client, changed({}));
    expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(["orders", "stats"])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["orders", "detail", 101])?.isInvalidated).toBe(
      true,
    );
    expect(client.getQueryState(["orders", "detail", 102])?.isInvalidated).toBe(
      false,
    );
  });

  it("does nothing harmful for an order that is not cached, or a malformed payload", () => {
    applyMessage(client, changed({ order_id: 999 }));
    applyMessage(client, { type: "order.status_changed", data: null });
    applyMessage(client, {
      type: "order.status_changed",
      data: { order_id: "x" },
    });
    expect(rows().map((r) => r.status)).toEqual(["pending", "pending"]);
    expect(client.getQueryData(["orders", "detail", 999])).toBeUndefined();
  });
});

describe("order.created", () => {
  const created = {
    type: "order.created",
    data: {
      order_id: 103,
      status: "pending",
      status_label: "تم استلام طلبك",
      created_at: "2026-11-01T12:00:00Z",
      customer_name: "سلمى",
      items_count: 1,
      delivery_method_name: "توصيل دمشق",
      is_pickup: false,
    },
  };

  it("invalidates the list and stats (the row itself comes from REST) and notifies", () => {
    const notifyNewOrder = vi.fn();
    client.setQueryData(["orders", "stats"], {});
    applyMessage(client, created, { notifyNewOrder });
    expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(["orders", "stats"])?.isInvalidated).toBe(true);
    expect(rows()).toHaveLength(2); // never fabricates a row from the thin payload
    expect(notifyNewOrder).toHaveBeenCalledWith(
      expect.objectContaining({ order_id: 103, customer_name: "سلمى" }),
    );
  });

  it("ignores a payload without an order id", () => {
    const notifyNewOrder = vi.fn();
    applyMessage(
      client,
      { type: "order.created", data: {} },
      { notifyNewOrder },
    );
    expect(notifyNewOrder).not.toHaveBeenCalled();
  });
});

describe("other messages and resync", () => {
  it("unknown types change nothing", () => {
    applyMessage(client, { type: "something.else", data: { order_id: 101 } });
    expect(client.getQueryState(listKey)?.isInvalidated).toBe(false);
  });

  it("resyncOrders marks every orders query (list, detail, stats) for refetch", () => {
    resyncOrders(client);
    expect(client.getQueryState(listKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(["orders", "detail", 101])?.isInvalidated).toBe(
      true,
    );
  });
});
