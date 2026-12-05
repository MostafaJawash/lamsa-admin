import { describe, expect, it } from "vitest";

import { PIN_LIMIT, moveId } from "@/features/best-sellers";

describe("moveId", () => {
  it("moves an item up and down", () => {
    expect(moveId([1, 2, 3], 2, -1)).toEqual([1, 3, 2]);
    expect(moveId([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
  });
  it("leaves the order alone at the edges and out of range, without mutating", () => {
    const ids = [1, 2, 3];
    expect(moveId(ids, 0, -1)).toEqual([1, 2, 3]);
    expect(moveId(ids, 2, 1)).toEqual([1, 2, 3]);
    expect(moveId(ids, -1, 1)).toEqual([1, 2, 3]);
    expect(ids).toEqual([1, 2, 3]);
  });
  it("knows the backend limit", () => {
    expect(PIN_LIMIT).toBe(24);
  });
});
