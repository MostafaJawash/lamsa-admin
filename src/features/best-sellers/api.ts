import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  fetchBestSellers,
  pinBestSeller,
  reorderBestSellers,
  unpinBestSeller,
  type BestSeller,
} from "./requests";

export type { BestSeller };

export const bestSellerKeys = {
  all: ["best-sellers"] as const,
  list: ["best-sellers", "list"] as const,
};

/** The pinned list (not paged, at most 24), in rank order. */
export function useBestSellers() {
  return useQuery({
    queryKey: bestSellerKeys.list,
    queryFn: fetchBestSellers,
  });
}

function useInvalidate() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: bestSellerKeys.all });
}

export function usePinBestSeller() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (productId: number) => pinBestSeller(productId),
    onSettled: invalidate,
  });
}

export function useUnpinBestSeller() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (productId: number) => unpinBestSeller(productId),
    onSettled: invalidate,
  });
}

/** Refetches on settle, so a rejected order (changed set) falls back to the server's list. */
export function useReorderBestSellers() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (ids: number[]) => reorderBestSellers(ids),
    onSettled: invalidate,
  });
}
