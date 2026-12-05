import { expect, test, type Page } from "@playwright/test";

/**
 * Persisted admin session across real page reloads. The auth endpoints are mocked in the
 * browser (`page.route`), so this needs no backend: the mock keeps single-use refresh tokens
 * like the real one, which also proves the rotated token is what gets stored.
 */
const API = process.env.E2E_API_BASE_URL ?? "http://127.0.0.1:8001/api/v1";
const KEY = "lamsa_admin_rt";

const user = {
  id: "u1",
  name: "Admin",
  phone: "+963933000000",
  role: "admin",
  must_change_password: false,
};

async function mockAuth(page: Page) {
  const valid = new Set<string>();
  let counter = 0;
  const issue = () => {
    const refresh = `rt-${++counter}`;
    valid.add(refresh);
    return {
      access_token: `at-${counter}`,
      refresh_token: refresh,
      expires_in: 900,
      refresh_expires_in: 5_184_000,
      user,
    };
  };
  const seen: string[] = [];
  await page.route(`${API}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    const body = route.request().postDataJSON() as
      { refresh_token?: string } | undefined;
    seen.push(path);
    if (path === "/auth/login") return route.fulfill({ json: issue() });
    if (path === "/auth/refresh") {
      const token = body?.refresh_token ?? "";
      if (!valid.delete(token))
        return route.fulfill({
          status: 401,
          json: { error: { code: "INVALID_REFRESH_TOKEN", message: "x" } },
        });
      return route.fulfill({ json: issue() });
    }
    if (path === "/auth/logout") {
      valid.delete(body?.refresh_token ?? "");
      return route.fulfill({ json: {} });
    }
    return route.fulfill({
      status: 404,
      json: { error: { code: "NOT_FOUND", message: "x" } },
    });
  });
  return { valid, seen };
}

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("رقم الهاتف").fill("0933000000");
  await page.getByLabel("كلمة المرور").fill("anything");
  await page.getByRole("button", { name: "دخول" }).click();
  await expect(
    page.getByRole("button", { name: "تسجيل الخروج" }),
  ).toBeVisible();
}

test("a reload keeps the admin signed in and stores only the rotated refresh token", async ({
  page,
}) => {
  await mockAuth(page);
  await signIn(page);
  expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).toBe("rt-1");

  await page.reload();
  await expect(
    page.getByRole("button", { name: "تسجيل الخروج" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).toBe("rt-2");

  // a deep link also restores before rendering, and /login bounces a signed-in admin
  await page.goto("/orders");
  await expect(page).toHaveURL(/\/orders$/);
  await page.goto("/login");
  await expect(page).toHaveURL(/\/$/);

  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(stored).not.toContain("at-");
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
});

test("logout clears the persisted token, so a reload lands on /login", async ({
  page,
}) => {
  const { valid } = await mockAuth(page);
  await signIn(page);
  await page.getByRole("button", { name: "تسجيل الخروج" }).click();
  await expect(page).toHaveURL(/\/login$/);

  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  expect(valid.size).toBe(0); // revoked on the server too

  await page.reload();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/products");
  await expect(page).toHaveURL(/\/login$/);
});

test("an invalid persisted token falls back to /login and is removed", async ({
  page,
}) => {
  await mockAuth(page);
  await page.addInitScript(
    ([k]) => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem(k as string, "stale-token");
        sessionStorage.setItem("seeded", "1");
      }
    },
    [KEY],
  );
  await page.goto("/orders");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("رقم الهاتف")).toBeVisible();
  expect(await page.evaluate((k) => localStorage.getItem(k), KEY)).toBeNull();
});
