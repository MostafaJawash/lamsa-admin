import type { Client } from "openapi-fetch";

import { api, unwrap } from "@/lib/api/client";
import { env } from "@/lib/env";

import { RealtimeClient } from "./client";
import type { RealtimeMessage, TicketResponse } from "./types";

type TicketPaths = {
  "/realtime/ticket": {
    parameters: { query?: never; header?: never; path?: never; cookie?: never };
    get?: never;
    put?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
    post: {
      parameters: {
        query?: never;
        header?: never;
        path?: never;
        cookie?: never;
      };
      requestBody?: never;
      responses: {
        200: {
          headers: { [name: string]: unknown };
          content: { "application/json": TicketResponse };
        };
      };
    };
  };
};

/** The same authenticated client (token attach + refresh on expiry), typed for the one extra path. */
const ticketApi = api as unknown as Client<TicketPaths>;

export async function requestTicket(): Promise<TicketResponse> {
  const reply = await unwrap(ticketApi.POST("/realtime/ticket"));
  if (
    typeof reply?.ticket !== "string" ||
    !reply.ticket ||
    typeof reply.ws_path !== "string"
  )
    throw new Error("Malformed realtime ticket response");
  return reply;
}

/**
 * `VITE_API_BASE_URL` with http(s) swapped for ws(s), plus the server's `ws_path` and the
 * ticket. `ws_path` must be an absolute path on the same host: the ticket never goes elsewhere.
 */
export function buildSocketUrl(
  ticket: TicketResponse,
  apiBaseUrl: string = env.API_BASE_URL,
): string {
  if (!ticket.ws_path.startsWith("/") || ticket.ws_path.startsWith("//"))
    throw new Error("Unexpected ws_path");
  const origin = new URL(apiBaseUrl).origin.replace(/^http/, "ws");
  return `${origin}${ticket.ws_path}?ticket=${encodeURIComponent(ticket.ticket)}`;
}

export function createRealtimeClient(handlers: {
  onMessage: (message: RealtimeMessage) => void;
  onResync: () => void;
}): RealtimeClient {
  return new RealtimeClient({
    fetchTicket: requestTicket,
    buildUrl: (ticket) => buildSocketUrl(ticket),
    onStopped: (reason) => {
      console.warn(
        `Realtime stopped (${reason}); the dashboard keeps using REST.`,
      );
    },
    ...handlers,
  });
}
