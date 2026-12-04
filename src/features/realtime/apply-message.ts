import type { InfiniteData, QueryClient } from "@tanstack/react-query";

import { markNewOrder } from "@/features/orders/new-orders";
import { statusLabel } from "@/features/orders/status";
import type { OrderDetail, OrderSummary } from "@/features/orders/types";
import type { RealtimeMessage } from "@/lib/realtime/types";

type OrderCreated = {
  order_id: number;
  status?: string;
  status_label?: string;
  customer_name?: string;
};

type OrderStatusChanged = {
  order_id: number;
  to_status?: string;
  status_label?: string;
};

type ListPage = { items: OrderSummary[] } & Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasOrderId<T extends { order_id: number }>(data: unknown): data is T {
  return isRecord(data) && Number.isInteger(data.order_id);
}

/** Realtime only ever carries ids and labels; money, phones and addresses come from REST. */
function patchStatus<T extends { status: string; status_label: string }>(
  order: T,
  change: OrderStatusChanged,
): T {
  const status = change.to_status ?? order.status;
  return {
    ...order,
    status,
    // Defensive: the backend always sends status_label (Arabic, pickup-aware).
    status_label:
      change.status_label ??
      (change.to_status ? statusLabel(change.to_status) : order.status_label),
  } as T;
}

function patchLists(client: QueryClient, change: OrderStatusChanged): void {
  client.setQueriesData<ListPage | InfiniteData<ListPage>>(
    { queryKey: ["orders", "list"] },
    (cached) => {
      if (!cached || !("items" in cached) || !Array.isArray(cached.items))
        return cached;
      if (!cached.items.some((order) => order.id === change.order_id))
        return cached;
      return {
        ...cached,
        items: cached.items.map((order) =>
          order.id === change.order_id ? patchStatus(order, change) : order,
        ),
      };
    },
  );
}

/** Refetch what is on screen: realtime events are not replayed, so this is the safety net. */
export function resyncOrders(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: ["orders"] });
}

export type MessageEffects = {
  /** Called for each live `order.created`, for the toast. */
  notifyNewOrder?: (order: OrderCreated) => void;
};

/** Applies one realtime message to the query cache (and the new-order highlight store). */
export function applyMessage(
  client: QueryClient,
  message: RealtimeMessage,
  effects: MessageEffects = {},
): void {
  switch (message.type) {
    case "order.created": {
      if (!hasOrderId<OrderCreated>(message.data)) return;
      const order = message.data;
      markNewOrder(order.order_id);
      // The new row's customer, totals and sort position come from the list endpoint.
      void client.invalidateQueries({ queryKey: ["orders", "list"] });
      void client.invalidateQueries({ queryKey: ["orders", "stats"] });
      effects.notifyNewOrder?.(order);
      return;
    }
    case "order.status_changed": {
      if (!hasOrderId<OrderStatusChanged>(message.data)) return;
      const change = message.data;
      patchLists(client, change);
      const detailKey = ["orders", "detail", change.order_id] as const;
      client.setQueryData<OrderDetail>(detailKey, (order) =>
        order ? patchStatus(order, change) : order,
      );
      // Instant feedback above; the refetch brings history, timeline and next steps.
      void client.invalidateQueries({ queryKey: detailKey });
      void client.invalidateQueries({ queryKey: ["orders", "list"] });
      void client.invalidateQueries({ queryKey: ["orders", "stats"] });
      return;
    }
    default:
      return;
  }
}
