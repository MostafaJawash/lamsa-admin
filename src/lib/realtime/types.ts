/** Hand-typed contract of lamsa-backend's realtime feature (not in the generated schema). */

export type TicketResponse = {
  ticket: string;
  expires_in: number;
  ws_path: string;
  max_connection_seconds: number;
};

/** Every server message: `{ type, id, ts, data }`. */
export type RealtimeMessage = {
  type: string;
  id?: string;
  ts?: string;
  data?: unknown;
};

/** The slice of the browser WebSocket the client uses (so tests can fake it). */
export type SocketLike = {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  close(code?: number): void;
};

export type CreateSocket = (url: string) => SocketLike;

/** Close codes the backend uses (see the contract in the README). */
export const CLOSE = {
  /** Ticket missing, expired or already used: get a new one and retry. */
  badTicket: 4401,
  /** Origin not allowed: misconfiguration, never retried. */
  forbiddenOrigin: 4403,
  /** The 15-minute connection limit: reconnect right away with a new ticket. */
  maxLifetime: 4001,
  /** A 6th connection from the same admin evicted this one: do not reconnect. */
  evicted: 4408,
  /** Overloaded, or the ticket store is down: exponential backoff. */
  tryAgainLater: 1013,
} as const;
