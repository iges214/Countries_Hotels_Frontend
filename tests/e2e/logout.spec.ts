import { test, expect } from "@playwright/test";
import { mockApi, seed, token } from "./fixtures";

test("explicit guest logout revokes the session, returns home and Back cannot restore protected views", async ({ page }) => {
  await seed(page); await mockApi(page);
  const id = "11111111-1111-1111-1111-111111111111";
  const jwt = "x." + Buffer.from(JSON.stringify({ sub: "owner", exp: Math.floor(Date.now() / 1000) + 3600, session_id: id, idle_until: Math.floor(Date.now() / 1000) + 3600, session_until: Math.floor(Date.now() / 1000) + 86400 })).toString("base64url") + ".x";
  await page.addInitScript(value => sessionStorage.setItem("iges.token", value), jwt);
  const calls: { authorization?: string; header?: string }[] = [];
  await page.route("**/auth/session/*/logout", async route => {
    calls.push({ authorization: route.request().headers().authorization, header: route.request().headers()["x-iges-session"] });
    await route.fulfill({ status: 204 });
  });
  await page.goto("/profile");
  await page.getByRole("banner").getByRole("link", { name: "My bookings", exact: true }).click();
  await page.getByRole("button", { name: "Profile", exact: true }).click(); await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByRole("dialog", { name: "Sign out?" }).getByRole("button", { name: "Yes, sign out" }).click();
  await expect(page).toHaveURL(/\/$/); expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeNull();
  expect(calls).toEqual([{ authorization: "Bearer " + jwt, header: "1" }]);
  await page.goBack(); await expect(page.getByText("Sign in to view your profile and manage your reservations.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "My profile" })).toHaveCount(0);
});

test("a restored browser page reconciles logged-out storage instead of showing its cached authenticated view", async ({ page }) => {
  await seed(page, true); await mockApi(page); await page.goto("/profile");
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  await page.evaluate(() => {
    sessionStorage.removeItem("iges.token");
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await expect(page.getByText("Sign in to view your profile and manage your reservations.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Profile", exact: true })).toHaveCount(0);
});

test("restoring an old view preserves a newer account from storage", async ({ page }) => {
  await seed(page, true); await mockApi(page); await page.goto("/profile");
  const newer = token("newer-account");
  await page.evaluate(value => {
    sessionStorage.setItem("iges.token", value);
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  }, newer);
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBe(newer);
  expect(await page.evaluate(async () => {
    const url = performance.getEntriesByType("resource").find(entry => new URL(entry.name).pathname === "/src/api.ts")!.name;
    return (await import(url)).getSession()?.id;
  })).toBe("newer-account");
});
