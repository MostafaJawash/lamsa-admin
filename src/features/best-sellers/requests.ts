import { api, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

export type BestSeller = components["schemas"]["BestSellerOut"];

/** The pinned products in rank order. */
export function fetchBestSellers() {
  return unwrap(api.GET("/admin/best-sellers"));
}

/** Pins a product (at the end unless `position` is given) or moves an existing pin. */
export async function pinBestSeller(
  productId: number,
  position?: number,
): Promise<void> {
  await unwrap(
    api.PUT("/admin/best-sellers/{product_id}", {
      params: { path: { product_id: productId } },
      body: position === undefined ? {} : { position },
    }),
  );
}

export async function unpinBestSeller(productId: number): Promise<void> {
  await unwrap(
    api.DELETE("/admin/best-sellers/{product_id}", {
      params: { path: { product_id: productId } },
    }),
  );
}

/** Must be exactly the current pinned set, in the new order. */
export function reorderBestSellers(productIds: number[]) {
  return unwrap(
    api.PUT("/admin/best-sellers/order", {
      body: { product_ids: productIds },
    }),
  );
}
