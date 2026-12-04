import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { createRealtimeClient } from "@/lib/realtime/connection";
import { m } from "@/messages";

import { applyMessage, resyncOrders } from "./apply-message";

/**
 * Mounted once under the auth guard: opens the realtime connection while an admin is
 * signed in and closes it when the guard unmounts (logout, session ended). Renders nothing.
 * The dashboard never waits on it; if it is down, REST works exactly as before.
 */
export function RealtimeConnection() {
  const client = useQueryClient();
  const navigate = useNavigate();
  // A ref, so a new `navigate` identity never tears down the socket.
  const navigateRef = useRef(navigate);
  useEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);

  useEffect(() => {
    const realtime = createRealtimeClient({
      onMessage: (message) =>
        applyMessage(client, message, {
          notifyNewOrder: (order) =>
            toast.info(m.orders.realtime.newOrder(order.order_id), {
              description: order.customer_name,
              action: {
                label: m.orders.view,
                onClick: () =>
                  void navigateRef.current(`/orders/${order.order_id}`),
              },
            }),
        }),
      onResync: () => resyncOrders(client),
    });
    realtime.start();
    return () => realtime.stop();
  }, [client]);

  return null;
}
