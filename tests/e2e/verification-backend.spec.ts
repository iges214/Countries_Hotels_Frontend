import { test, expect } from "@playwright/test";

test.skip(process.env.IGES_EMAIL_VERIFICATION_TESTS !== "1", "Requires the isolated ApiHarness in verification mode.");

test("real backend registration, inbox, scanner-safe confirmation and verified login work together", async ({ page, request }) => {
  test.setTimeout(90000);
  const origin = "http://127.0.0.1:5199";
  const email = `verify-${Date.now()}@example.test`;
  await page.route("https://example.com/**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const response = await route.fetch({ url: route.request().url().replace("http://127.0.0.1:5173", origin) });
    await route.fulfill({ response });
  });
  await page.goto("/register?returnTo=%2Fprofile");
  await expect(page.locator(".site-loader")).toHaveCount(0);
  await page.getByLabel("First name", { exact: true }).fill("Verification");
  await page.getByLabel("Last name", { exact: true }).fill("Guest");
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill("BrowserTestPassword1!");
  await page.getByLabel("Confirm password", { exact: true }).fill("BrowserTestPassword1!");
  await page.getByRole("button", { name: /Create/ }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox." })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeNull();
  expect((await request.post(origin + "/api/v1/auth/login", { data: { email, password: "BrowserTestPassword1!" } })).status()).toBe(403);
  const captured = await request.get(origin + "/harness/verification-link?email=" + encodeURIComponent(email));
  expect(captured.status()).toBe(200);
  const { link } = await captured.json();
  expect(new URL(link).hostname).toBe("127.0.0.1");
  expect(new URL(link).search).toBe("");
  let confirmations = 0;
  page.on("request", req => { if (req.url().endsWith("/auth/confirm-email")) confirmations++; });
  await page.goto(link);
  await expect(page.getByRole("button", { name: "Verify email", exact: true })).toBeVisible();
  expect(confirmations).toBe(0);
  await page.screenshot({ path: "../output/email-verification/screens/desktop-confirm.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "../output/email-verification/screens/mobile-confirm.png", fullPage: true });
  await page.getByRole("button", { name: "Verify email", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your email has been verified" })).toBeVisible();
  expect(confirmations).toBe(1);
  await page.screenshot({ path: "../output/email-verification/screens/mobile-success.png", fullPage: true });
  await page.getByRole("main").getByRole("link", { name: "Sign in", exact: true }).click();
  await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill("BrowserTestPassword1!");
  await page.getByRole("button", { name: "Sign in & continue" }).click();
  await expect(page).toHaveURL(/\/booking$/);
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeTruthy();
});
