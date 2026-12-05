import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { ErrorState } from "@/components/shared/error-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  BestSellersList,
  PIN_LIMIT,
  PinProductPicker,
  moveId,
  useBestSellers,
  usePinBestSeller,
  useReorderBestSellers,
  useUnpinBestSeller,
  type BestSeller,
} from "@/features/best-sellers";
import { errorMessage } from "@/lib/errors";
import { m } from "@/messages";

/** /best-sellers: pin products, order them, unpin them; at most 24. */
export function BestSellersPage() {
  const query = useBestSellers();
  const pin = usePinBestSeller();
  const unpin = useUnpinBestSeller();
  const reorder = useReorderBestSellers();
  const [removing, setRemoving] = useState<BestSeller | null>(null);
  const [limitError, setLimitError] = useState<string | null>(null);
  const t = m.bestSellers;
  const rows = query.data ?? [];
  const full = rows.length >= PIN_LIMIT;
  const busy = pin.isPending || unpin.isPending || reorder.isPending;

  const onPin = (product: { id: number; name: string }) => {
    setLimitError(null);
    pin.mutate(product.id, {
      onSuccess: () => toast.success(`${t.pinned}: ${product.name}`),
      onError: (error) => {
        const message = errorMessage(error);
        // the list may be stale (another admin filled it): show the reason next to the picker
        setLimitError(message);
        toast.error(message);
      },
    });
  };

  const move = (row: BestSeller, direction: -1 | 1) => {
    const ids = rows.map((r) => r.product_id);
    const next = moveId(ids, ids.indexOf(row.product_id), direction);
    reorder.mutate(next, {
      onSuccess: () => toast.success(t.reordered),
      onError: (error) => toast.error(errorMessage(error)),
    });
  };

  const confirmRemove = () => {
    if (!removing) return;
    unpin.mutate(removing.product_id, {
      onSuccess: () => toast.success(t.removed),
      onError: (error) => toast.error(errorMessage(error)),
      onSettled: () => setRemoving(null),
    });
  };

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">{t.title}</h1>
        <Badge
          variant={full ? "destructive" : "outline"}
          data-testid="best-sellers-count"
          aria-label={`${t.count}: ${rows.length} / ${PIN_LIMIT}`}
        >
          <bdi dir="ltr" className="tabular-nums">
            {rows.length} / {PIN_LIMIT}
          </bdi>
        </Badge>
      </div>
      <p className="text-sm text-ink-muted">{t.hint}</p>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">{t.addLabel}</span>
        {full ? (
          <p role="alert" className="text-sm text-danger">
            {t.limitReached}
          </p>
        ) : null}
        <PinProductPicker
          pinnedIds={new Set(rows.map((r) => r.product_id))}
          disabled={full}
          onPin={onPin}
        />
        {limitError ? (
          <p role="alert" className="text-sm text-danger">
            {limitError}
          </p>
        ) : null}
      </div>

      {query.isError && !query.data ? (
        <ErrorState message={errorMessage(query.error)}>
          <Button variant="outline" onClick={() => void query.refetch()}>
            {m.common.retry}
          </Button>
        </ErrorState>
      ) : (
        <BestSellersList
          rows={rows}
          loading={query.isPending}
          busy={busy}
          onMove={move}
          onRemove={setRemoving}
        />
      )}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t.removeTitle}
        description={`${removing?.name ?? ""} — ${t.removeDescription}`}
        confirmLabel={t.removeConfirm}
        destructive
        pending={unpin.isPending}
        onConfirm={confirmRemove}
      />
    </section>
  );
}
