import { useMemo, useState } from "react";

import { SearchPicker } from "@/components/shared/search-picker";
import { DEFAULT_PARAMS, useProducts } from "@/features/products";
import { useDebounced } from "@/hooks/use-debounced";
import { m } from "@/messages";

type Props = {
  /** Product ids that are pinned already; they are not offered again. */
  pinnedIds: ReadonlySet<number>;
  disabled: boolean;
  onPin: (product: { id: number; name: string }) => void;
};

/** Searches products (same server-side search as the banner link picker) and pins the pick. */
export function PinProductPicker({ pinnedIds, disabled, onPin }: Props) {
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim());
  const products = useProducts({ ...DEFAULT_PARAMS, q });
  const byId = useMemo(
    () => new Map((products.data?.items ?? []).map((p) => [p.id, p])),
    [products.data],
  );
  const options = useMemo(
    () =>
      (products.data?.items ?? [])
        .filter((p) => !pinnedIds.has(p.id))
        .map((p) => ({ value: String(p.id), label: p.name, hint: p.slug })),
    [products.data, pinnedIds],
  );
  if (disabled) return null;
  return (
    <SearchPicker
      id="best-seller-product"
      selected={null}
      options={options}
      query={query}
      onQueryChange={setQuery}
      onSelect={(option) => {
        const product = byId.get(Number(option.value));
        if (!product) return;
        onPin({ id: product.id, name: product.name });
        setQuery("");
      }}
      onClear={() => setQuery("")}
      placeholder={m.bestSellers.search}
      loading={products.isFetching}
    />
  );
}
