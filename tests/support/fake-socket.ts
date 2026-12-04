import type { SocketLike } from "@/lib/realtime/types";

/** A scripted WebSocket: tests decide when it opens, what it receives and how it closes. */
export class FakeSocket implements SocketLike {
  static instances: FakeSocket[] = [];
  static reset() {
    FakeSocket.instances = [];
  }
  static get last(): FakeSocket {
    return FakeSocket.instances[FakeSocket.instances.length - 1] as FakeSocket;
  }

  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  closedByClient: number | null = null;

  readonly url: string;

  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }

  close(code = 1000) {
    this.closedByClient = code;
  }

  open() {
    this.onopen?.({});
  }

  /** The server sends `{type, id, ts, data}`. */
  send(type: string, data: unknown = {}) {
    this.sendRaw(
      JSON.stringify({ type, id: "1", ts: "2026-11-01T10:31:00Z", data }),
    );
  }

  sendRaw(raw: unknown) {
    this.onmessage?.({ data: raw });
  }

  ready() {
    this.open();
    this.send("connection.ready", {});
  }

  /** The server (or network) closes the connection. */
  serverClose(code: number) {
    this.onerror?.({});
    this.onclose?.({ code });
  }
}
