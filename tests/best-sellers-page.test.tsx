import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { navItems } from "@/components/layout/nav-items";
import type { BestSeller } from "@/features/best-sellers";
import { m } from "@/messages";
import { BestSellersPage } from "@/pages/best-sellers";

import {
  listItem,
  mockBackend,
  renderRoutes,
  type Handlers,
} from "./support/backend-mock";

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}));
vi.mock("sonner", () => ({ toast }));

function pinned(id: number, over: Partial<BestSeller> = {}): BestSeller {
  return {
    product_id: id,
    slug: `p-${id}`,
    name: `منتج ${id}`,
    rank: id,
    is_visible: true,
    ...over,
  };
}

const list = (items: unknown[]) => ({
  items,
  page: 1,
  page_size: 100,
  total: items.length,
});

/** A stateful fake of the best-sellers endpoints. */
function backend(initial: BestSeller[], extra: Handlers = {}) {
  let rows = initial;
  const handlers: Handlers = {
    "GET /admin/best-sellers": () => ({ body: rows }),
    "PUT /admin/best-sellers/order": (req) => {
      void req;
      return { body: rows };
    },
    "GET /admin/products": (req) => {
      const q = new URL(req.url).searchParams.get("q");
      const all = [
        listItem({ id: 7, name: "كريم الورد", slug: "rose-cream" }),
        listItem({ id: 8, name: "عطر الياسمين", slug: "jasmine" }),
        listItem({ id: 1, name: "منتج 1", slug: "p-1" }),
      ];
      return {
        body: list(q ? all.filter((p) => p.name.includes(q)) : all),
      };
    },
    ...extra,
  };
  return {
    handlers,
    set: (next: BestSeller[]) => (rows = next),
  };
}

const routes = [{ path: "/best-sellers", element: <BestSellersPage /> }];

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const names = () =>
  screen
    .getAllByTestId("best-seller-row")
    .map((row) => within(row).getByText(/^منتج \d+$/).textContent);

describe("best sellers page", () => {
  it("lists the pinned products in order with a count", async () => {
    mockBackend(backend([pinned(3), pinned(1), pinned(2)]).handlers);
    renderRoutes(routes, "/best-sellers");
    expect(screen.getByTestId("best-sellers-loading")).toBeInTheDocument();
    await screen.findAllByTestId("best-seller-row");
    expect(names()).toEqual(["منتج 3", "منتج 1", "منتج 2"]);
    expect(screen.getByTestId("best-sellers-count")).toHaveTextContent(
      "3 / 24",
    );
    expect(screen.queryByText(m.bestSellers.hiddenNow)).toBeNull();
  });

  it("flags a hidden / sold-out product but keeps it in the list", async () => {
    mockBackend(
      backend([pinned(1), pinned(2, { is_visible: false })]).handlers,
    );
    renderRoutes(routes, "/best-sellers");
    const rows = await screen.findAllByTestId("best-seller-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).queryByText("مخفي حاليًا")).toBeNull();
    expect(within(rows[1]!).getByText("مخفي حاليًا")).toBeInTheDocument();
  });

  it("shows an empty state", async () => {
    mockBackend(backend([]).handlers);
    renderRoutes(routes, "/best-sellers");
    expect(await screen.findByText(m.bestSellers.empty)).toBeInTheDocument();
    expect(screen.getByTestId("best-sellers-count")).toHaveTextContent(
      "0 / 24",
    );
  });

  it("shows an error state with retry when the list fails", async () => {
    let fail = true;
    const b = backend([pinned(1)]);
    mockBackend({
      ...b.handlers,
      "GET /admin/best-sellers": () =>
        fail
          ? { status: 500, body: { error: { code: "INTERNAL", message: "x" } } }
          : { body: [pinned(1)] },
    });
    renderRoutes(routes, "/best-sellers");
    fireEvent.click(
      await screen.findByRole("button", { name: m.common.retry }),
    );
    fail = false;
    await screen.findAllByTestId("best-seller-row");
  });

  describe("product picker and pinning", () => {
    it("searches products server-side, hides already pinned ones, and pins at the end", async () => {
      const b = backend([pinned(1)]);
      const calls = mockBackend({
        ...b.handlers,
        "PUT /admin/best-sellers/{id}": () => ({}),
        "PUT /admin/best-sellers/8": () => {
          b.set([pinned(1), pinned(8)]);
          return { status: 200, body: {} };
        },
      });
      renderRoutes(routes, "/best-sellers");
      await screen.findAllByTestId("best-seller-row");

      const search = screen.getByRole("searchbox", {
        name: m.bestSellers.search,
      });
      // product 1 is pinned already: not offered
      await screen.findByRole("option", { name: /كريم الورد/ });
      expect(screen.queryByRole("option", { name: /منتج 1/ })).toBeNull();

      fireEvent.change(search, { target: { value: "عطر" } });
      await waitFor(() =>
        expect(
          calls.some(
            (c) =>
              c.path === "/admin/products" &&
              c.url.searchParams.get("q") === "عطر",
          ),
        ).toBe(true),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: /عطر الياسمين/ }),
      );

      await waitFor(() => expect(names()).toHaveLength(2));
      const put = calls.find(
        (c) => c.method === "PUT" && c.path === "/admin/best-sellers/8",
      );
      expect(put?.body).toEqual({});
      expect(toast.success).toHaveBeenCalled();
      expect(screen.getByTestId("best-sellers-count")).toHaveTextContent(
        "2 / 24",
      );
    });

    it("shows the limit message when the server answers 409 BEST_SELLER_PIN_LIMIT", async () => {
      const b = backend([pinned(1)]);
      mockBackend({
        ...b.handlers,
        "PUT /admin/best-sellers/7": () => ({
          status: 409,
          body: { error: { code: "BEST_SELLER_PIN_LIMIT" } },
        }),
      });
      renderRoutes(routes, "/best-sellers");
      await screen.findAllByTestId("best-seller-row");
      fireEvent.click(
        await screen.findByRole("button", { name: /كريم الورد/ }),
      );
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(
        m.errors.byCode.BEST_SELLER_PIN_LIMIT as string,
      );
      expect(toast.error).toHaveBeenCalledWith(
        m.errors.byCode.BEST_SELLER_PIN_LIMIT,
      );
      expect(names()).toEqual(["منتج 1"]);
    });

    it("at 24 pins it shows 24 / 24, a limit notice, and no picker", async () => {
      const full = Array.from({ length: 24 }, (_, i) => pinned(i + 100));
      mockBackend(backend(full).handlers);
      renderRoutes(routes, "/best-sellers");
      await screen.findAllByTestId("best-seller-row");
      expect(screen.getByTestId("best-sellers-count")).toHaveTextContent(
        "24 / 24",
      );
      expect(screen.getByText(m.bestSellers.limitReached)).toBeInTheDocument();
      expect(
        screen.queryByRole("searchbox", { name: m.bestSellers.search }),
      ).toBeNull();
    });
  });

  describe("reordering", () => {
    it("sends the whole new order and disables the edge buttons", async () => {
      const b = backend([pinned(1), pinned(2), pinned(3)]);
      const calls = mockBackend(b.handlers);
      renderRoutes(routes, "/best-sellers");
      await screen.findAllByTestId("best-seller-row");

      expect(
        screen.getByRole("button", { name: "نقل للأعلى: منتج 1" }),
      ).toBeDisabled();
      expect(
        screen.getByRole("button", { name: "نقل للأسفل: منتج 3" }),
      ).toBeDisabled();

      fireEvent.click(
        screen.getByRole("button", { name: "نقل للأعلى: منتج 3" }),
      );
      await waitFor(() =>
        expect(calls.some((c) => c.path === "/admin/best-sellers/order")).toBe(
          true,
        ),
      );
      const put = calls.find((c) => c.path === "/admin/best-sellers/order");
      expect(put?.method).toBe("PUT");
      expect(put?.body).toEqual({ product_ids: [1, 3, 2] });
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith(m.bestSellers.reordered),
      );
    });

    it("reports a rejected reorder and reloads the server's list", async () => {
      const b = backend([pinned(1), pinned(2)]);
      const calls = mockBackend({
        ...b.handlers,
        "PUT /admin/best-sellers/order": () => ({
          status: 422,
          body: { error: { code: "BEST_SELLER_ORDER_MISMATCH" } },
        }),
      });
      renderRoutes(routes, "/best-sellers");
      await screen.findAllByTestId("best-seller-row");
      fireEvent.click(
        screen.getByRole("button", { name: "نقل للأسفل: منتج 1" }),
      );
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(toast.error).toHaveBeenCalledWith(
        m.errors.byCode.BEST_SELLER_ORDER_MISMATCH,
      );
      await waitFor(() =>
        expect(
          calls.filter(
            (c) => c.method === "GET" && c.path === "/admin/best-sellers",
          ).length,
        ).toBeGreaterThan(1),
      );
    });
  });

  describe("unpinning", () => {
    it("asks for confirmation, then deletes", async () => {
      const b = backend([pinned(1), pinned(2)]);
      const calls = mockBackend({
        ...b.handlers,
        "DELETE /admin/best-sellers/1": () => {
          b.set([pinned(2)]);
          return { status: 204 };
        },
      });
      renderRoutes(routes, "/best-sellers");
      await screen.findAllByTestId("best-seller-row");
      fireEvent.click(
        screen.getByRole("button", { name: `${m.bestSellers.unpin}: منتج 1` }),
      );
      // nothing is sent before confirming
      expect(calls.some((c) => c.method === "DELETE")).toBe(false);
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(
        within(dialog).getByRole("button", {
          name: m.bestSellers.removeConfirm,
        }),
      );
      await waitFor(() => expect(names()).toEqual(["منتج 2"]));
      expect(
        calls.some(
          (c) => c.method === "DELETE" && c.path === "/admin/best-sellers/1",
        ),
      ).toBe(true);
      expect(toast.success).toHaveBeenCalledWith(m.bestSellers.removed);
    });

    it("cancelling sends nothing", async () => {
      const calls = mockBackend(backend([pinned(1)]).handlers);
      renderRoutes(routes, "/best-sellers");
      await screen.findAllByTestId("best-seller-row");
      fireEvent.click(
        screen.getByRole("button", { name: `${m.bestSellers.unpin}: منتج 1` }),
      );
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(
        within(dialog).getByRole("button", { name: m.common.cancel }),
      );
      expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    });
  });
});

describe("navigation", () => {
  it("has a best-sellers entry right after products", () => {
    const i = navItems.findIndex((n) => n.to === "/best-sellers");
    expect(i).toBeGreaterThan(-1);
    expect(navItems[i]!.label).toBe("الأكثر مبيعًا");
    expect(navItems[i - 1]!.to).toBe("/products");
  });
});
