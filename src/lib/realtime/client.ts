import {
  CLOSE,
  type CreateSocket,
  type RealtimeMessage,
  type SocketLike,
  type TicketResponse,
} from "./types";

export const BACKOFF_BASE_MS = 1_000;
export const BACKOFF_MAX_MS = 30_000;

/**
 * Delay before reconnect attempt number `attempt` (0-based): 1s, 2s, 4s ... capped at 30s,
 * with jitter that keeps between half and all of the step (so a restart of the backend
 * does not bring every admin back in the same instant).
 */
export function backoffDelay(attempt: number, random: number): number {
  const step = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** attempt);
  return Math.round(step * (0.5 + 0.5 * random));
}

export type RealtimeOptions = {
  /** An authenticated ticket request (the API client refreshes an expired token itself). */
  fetchTicket: () => Promise<TicketResponse>;
  /** Builds the full `ws(s)://` URL from the ticket response. */
  buildUrl: (ticket: TicketResponse) => string;
  /** Called for every business message (`order.created`, `order.status_changed`, ...). */
  onMessage: (message: RealtimeMessage) => void;
  /**
   * Realtime events are never replayed: called whenever something may have been missed
   * (the `resync` message, or a connection that follows a drop or a failed attempt).
   */
  onResync: () => void;
  createSocket?: CreateSocket;
  random?: () => number;
  /** Reports a permanent stop (4403 / 4408) so the app can log it. */
  onStopped?: (reason: "forbidden_origin" | "evicted") => void;
};

const defaultCreateSocket: CreateSocket = (url) =>
  new WebSocket(url) as unknown as SocketLike;

/**
 * One-way realtime connection: ticket, socket, reconnect. It is an enhancement only:
 * every failure is swallowed and retried quietly, and nothing else depends on it.
 */
export class RealtimeClient {
  private readonly options: RealtimeOptions;
  private running = false;
  private socket: SocketLike | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped on every start/stop/connect so late async results are discarded. */
  private generation = 0;
  private attempt = 0;
  private needsResync = false;
  private immediateRetries = 0;

  constructor(options: RealtimeOptions) {
    this.options = options;
  }

  get isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.attempt = 0;
    this.immediateRetries = 0;
    this.needsResync = false;
    void this.connect();
  }

  stop(): void {
    this.running = false;
    this.generation += 1;
    this.clearTimer();
    this.detach();
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private detach(): void {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    try {
      socket.close(1000);
    } catch {
      // already closed
    }
  }

  private schedule(delayMs: number): void {
    if (!this.running) return;
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.connect();
    }, delayMs);
  }

  private retryWithBackoff(): void {
    const random = (this.options.random ?? Math.random)();
    this.schedule(backoffDelay(this.attempt, random));
    this.attempt += 1;
  }

  private async connect(): Promise<void> {
    if (!this.running) return;
    this.generation += 1;
    const generation = this.generation;
    let url: string;
    try {
      url = this.options.buildUrl(await this.options.fetchTicket());
    } catch {
      // Realtime disabled (404/503), network down, session gone: keep trying quietly.
      if (generation !== this.generation) return;
      this.needsResync = true;
      this.retryWithBackoff();
      return;
    }
    if (generation !== this.generation || !this.running) return;

    let socket: SocketLike;
    try {
      socket = (this.options.createSocket ?? defaultCreateSocket)(url);
    } catch {
      this.needsResync = true;
      this.retryWithBackoff();
      return;
    }
    this.socket = socket;
    socket.onmessage = (event) => {
      if (this.socket === socket) this.handleRaw(event.data);
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.handleClose(event.code);
    };
    // `close` always follows `error`, which is where the retry is decided.
    socket.onerror = () => {};
  }

  private handleRaw(raw: unknown): void {
    let message: RealtimeMessage;
    try {
      const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : null;
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        typeof (parsed as { type?: unknown }).type !== "string"
      )
        return;
      message = parsed as RealtimeMessage;
    } catch {
      return;
    }
    switch (message.type) {
      case "connection.ready":
        this.attempt = 0;
        this.immediateRetries = 0;
        if (this.needsResync) {
          this.needsResync = false;
          this.options.onResync();
        }
        return;
      case "ping":
        return;
      case "reauth":
        // The 4001 close follows right away and reconnects with a fresh ticket.
        return;
      case "resync":
        this.options.onResync();
        return;
      default:
        this.options.onMessage(message);
    }
  }

  private handleClose(code: number): void {
    if (!this.running) return;
    this.needsResync = true;
    switch (code) {
      case CLOSE.forbiddenOrigin:
        this.running = false;
        this.options.onStopped?.("forbidden_origin");
        return;
      case CLOSE.evicted:
        this.running = false;
        this.options.onStopped?.("evicted");
        return;
      case CLOSE.maxLifetime:
        this.schedule(0);
        return;
      case CLOSE.badTicket:
        // One immediate retry with a new ticket; if that fails too, back off.
        if (this.immediateRetries < 1) {
          this.immediateRetries += 1;
          this.schedule(0);
        } else {
          this.retryWithBackoff();
        }
        return;
      default:
        // 1013 and anything unexpected (1006 network drop, 1011, ...).
        this.retryWithBackoff();
    }
  }
}
