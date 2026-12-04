/**
 * features/realtime: the app-wide live-update connection (orders for now).
 * `RealtimeConnection` is mounted under the auth guard; `applyMessage` maps each server
 * message onto the React Query cache. The socket itself lives in src/lib/realtime.
 */
export { applyMessage, resyncOrders } from "./apply-message";
export { RealtimeConnection } from "./realtime-connection";
