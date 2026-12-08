import { test, expect } from "@playwright/test";

test.skip(process.env.IGES_REAL_BACKEND_TESTS !== "1", "Requires the isolated ApiHarness on port 5199.");

test("account settings uses the backend owner email and a session-bound OTP reset", async ({ page, request }) => {
  test.setTimeout(90000); const origin = "http://127.0.0.1:5199";
  const email = `settings-${Date.now()}@example.test`;
  const registered = await request.post(origin + "/api/v1/auth/register", { data: { firstName: "Settings", lastName: "Recovery", email, password: "OriginalPassword1!" } });
  expect(registered.status()).toBe(200);
  if ((await registered.json()).verificationRequired) {
    const { link } = await (await request.get(origin + "/harness/verification-link?email=" + encodeURIComponent(email))).json();
    const fragment = new URLSearchParams(new URL(link).hash.slice(1));
    expect((await request.post(origin + "/api/v1/auth/confirm-email", { data: { userId: fragment.get("userId"), token: fragment.get("token") } })).status()).toBe(204);
  }
  await page.route("https://example.com/**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const response = await route.fetch({ url: route.request().url().replace("http://127.0.0.1:5173", origin) }); await route.fulfill({ response });
  });
  await page.goto("/login?returnTo=%2Fprofile"); await expect(page.locator(".site-loader")).toHaveCount(0);
  await page.getByLabel("Email address", { exact: true }).fill(email); await page.getByLabel("Password", { exact: true }).fill("OriginalPassword1!");
  await page.getByRole("button", { name: "Sign in & continue" }).click(); await expect(page).toHaveURL(/\/profile$/);
  const oldToken = (await page.evaluate(() => sessionStorage.getItem("iges.token")))!;
  await page.getByRole("button", { name: "Change password", exact: true }).click(); await page.getByRole("link", { name: "Forgot password?", exact: true }).click();
  await expect(page).toHaveURL(/\/account\/password-recovery$/);
  await expect(page.getByLabel("Registered email address")).toHaveValue(email); await expect(page.getByLabel("Registered email address")).toHaveAttribute("readonly", "");
  const outgoing = page.waitForRequest(r => r.url().endsWith("/account/password/recovery/request"));
  await page.getByRole("button", { name: "Send verification code" }).click(); expect((await outgoing).postData()).toBeNull();
  await expect(page.getByLabel("Verification code", { exact: true })).toBeVisible();
  const { code } = await (await request.get(origin + "/harness/recovery-code?email=" + encodeURIComponent(email))).json();
  await page.getByLabel("Verification code", { exact: true }).fill(code); await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await page.getByLabel("New password", { exact: true }).fill("SettingsRecovered1!"); await page.getByLabel("Confirm new password").fill("SettingsRecovered1!");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your password has been changed" })).toBeVisible();
  expect((await request.get(origin + "/api/v1/account", { headers: { Authorization: "Bearer " + oldToken } })).status()).toBe(401);
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Email address", { exact: true }).fill(email); await page.getByLabel("Password", { exact: true }).fill("SettingsRecovered1!");
  await page.getByRole("button", { name: "Sign in & continue" }).click();
  await expect(page).toHaveURL(/\/booking$/);
  await page.goto("/profile"); await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  const signedInAgain = (await page.evaluate(() => sessionStorage.getItem("iges.token")))!;
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByRole("dialog", { name: "Sign out?" }).getByRole("button", { name: "Yes, sign out" }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeNull();
  expect((await request.get(origin + "/api/v1/account", { headers: { Authorization: "Bearer " + signedInAgain } })).status()).toBe(401);
});
