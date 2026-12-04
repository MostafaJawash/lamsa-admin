import { useSyncExternalStore } from "react";

/**
 * Ids of orders that just arrived live, so the list can highlight them for a few seconds.
 * A tiny external store: the realtime layer writes, the orders table reads.
 */
export const NEW_ORDER_HIGHLIGHT_MS = 10_000;

let ids: ReadonlySet<number> = new Set();
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

function emit(next: ReadonlySet<number>): void {
  ids = next;
  for (const listener of listeners) listener();
}

export function markNewOrder(id: number): void {
  const existing = timers.get(id);
  if (existing !== undefined) clearTimeout(existing);
  timers.set(
    id,
    setTimeout(() => {
      timers.delete(id);
      const next = new Set(ids);
      next.delete(id);
      emit(next);
    }, NEW_ORDER_HIGHLIGHT_MS),
  );
  emit(new Set(ids).add(id));
}

export function clearNewOrders(): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  emit(new Set());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => ids;

export function useNewOrderIds(): ReadonlySet<number> {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
