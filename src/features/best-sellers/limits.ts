/** The most products that can be pinned (the backend answers 409 BEST_SELLER_PIN_LIMIT beyond it). */
export const PIN_LIMIT = 24;

/** `ids` with the item at `from` moved by `direction`; the same array when it cannot move. */
export function moveId<T>(
  ids: readonly T[],
  from: number,
  direction: -1 | 1,
): T[] {
  const to = from + direction;
  const next = [...ids];
  if (from < 0 || from >= ids.length || to < 0 || to >= ids.length) return next;
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
