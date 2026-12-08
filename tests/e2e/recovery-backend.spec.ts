import { test, expect } from "@playwright/test";

test.skip(process.env.IGES_REAL_BACKEND_TESTS !== "1", "Requires the isolated ApiHarness on port 5199.");

test("real backend OTP recovery changes the password and revokes old access without bypassing email verification", async ({ page, request }) => {
  test.setTimeout(90000);
  const origin = "http://127.0.0.1:5199";
  const email = `recover-${Date.now()}@example.test`;
  const registered = await request.post(origin + "/api/v1/auth/register", { data: { firstName: "Recovery", lastName: "Guest", email, password: "OriginalPassword1!" } });
  expect(registered.status()).toBe(200);
  if ((await registered.json()).verificationRequired) {
    const capture = await request.get(origin + "/harness/verification-link?email=" + encodeURIComponent(email));
    const { link } = await capture.json(); const fragment = new URLSearchParams(new URL(link).hash.slice(1));
    expect((await request.post(origin + "/api/v1/auth/confirm-email", { data: { userId: fragment.get("userId"), token: fragment.get("token") } })).status()).toBe(204);
  }
  await page.route("https://example.com/**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const response = await route.fetch({ url: route.request().url().replace("http://127.0.0.1:5173", origin) }); await route.fulfill({ response });
  });
  await page.goto("/login?returnTo=%2Fprofile");
  await expect(page.locator(".site-loader")).toHaveCount(0);
  await page.getByLabel("Email address", { exact: true }).fill(email); await page.getByLabel("Password", { exact: true }).fill("OriginalPassword1!");
  await page.getByRole("button", { name: "Sign in & continue" }).click(); await expect(page).toHaveURL(/\/profile$/);
  const oldToken = (await page.evaluate(() => sessionStorage.getItem("iges.token")))!;
  await page.goto("/forgot-password"); await expect(page.locator(".site-loader")).toHaveCount(0); await page.getByLabel("Email address", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Send verification code" }).click();
  await expect(page.getByLabel("Verification code", { exact: true })).toBeVisible();
  const captured = await request.get(origin + "/harness/recovery-code?email=" + encodeURIComponent(email)); expect(captured.status()).toBe(200);
  const { code } = await captured.json(); expect(code).toMatch(/^\d{6}$/);
  await page.getByLabel("Verification code", { exact: true }).fill(code); await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await page.getByLabel("New password", { exact: true }).fill("RecoveredPassword1!"); await page.getByLabel("Confirm new password").fill("RecoveredPassword1!");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your password has been changed" })).toBeVisible();
  expect((await request.get(origin + "/api/v1/account", { headers: { Authorization: "Bearer " + oldToken } })).status()).toBe(401);
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Email address", { exact: true }).fill(email); await page.getByLabel("Password", { exact: true }).fill("RecoveredPassword1!");
  await page.getByRole("button", { name: "Sign in & continue" }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeTruthy();
});
