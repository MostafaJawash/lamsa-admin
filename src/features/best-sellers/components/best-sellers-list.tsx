import { ArrowDownIcon, ArrowUpIcon, Trash2Icon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { m } from "@/messages";

import type { BestSeller } from "../api";

type Props = {
  rows: readonly BestSeller[];
  loading: boolean;
  /** Disables the controls while a change is being saved. */
  busy: boolean;
  onMove: (row: BestSeller, direction: -1 | 1) => void;
  onRemove: (row: BestSeller) => void;
};

/** The pinned products in rank order, with up/down and remove controls. */
export function BestSellersList({
  rows,
  loading,
  busy,
  onMove,
  onRemove,
}: Props) {
  const t = m.bestSellers;
  if (loading)
    return (
      <div className="flex flex-col gap-2" data-testid="best-sellers-loading">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-14 w-full" />
        ))}
      </div>
    );
  if (rows.length === 0)
    return (
      <div className="rounded-lg border border-dashed border-line p-6 text-center">
        <p className="font-medium">{t.empty}</p>
        <p className="text-sm text-ink-muted">{t.emptyHint}</p>
      </div>
    );
  return (
    <ol className="flex flex-col gap-2" aria-label={t.title}>
      {rows.map((row, index) => (
        <li
          key={row.product_id}
          data-testid="best-seller-row"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-line p-3"
        >
          <span className="w-6 text-center text-sm text-ink-muted tabular-nums">
            {index + 1}
          </span>
          <div className="flex min-w-40 flex-1 flex-col">
            <span className="font-medium">{row.name}</span>
            <bdi dir="ltr" className="text-xs text-ink-muted">
              {row.slug}
            </bdi>
          </div>
          {row.is_visible ? null : (
            <Badge variant="secondary">{t.hiddenNow}</Badge>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`${t.moveUp}: ${row.name}`}
            disabled={busy || index === 0}
            onClick={() => onMove(row, -1)}
          >
            <ArrowUpIcon />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`${t.moveDown}: ${row.name}`}
            disabled={busy || index === rows.length - 1}
            onClick={() => onMove(row, 1)}
          >
            <ArrowDownIcon />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`${t.unpin}: ${row.name}`}
            disabled={busy}
            onClick={() => onRemove(row)}
          >
            <Trash2Icon />
          </Button>
        </li>
      ))}
    </ol>
  );
}
