import { test, expect, type Page } from "@playwright/test";
import { mockApi, replaceBrowserSession, seed, token } from "./fixtures";

const receipt = { challengeId: "settings-challenge", resendAfterSeconds: 60, expiresInSeconds: 600 };
async function settings(page: Page) {
  await seed(page, true); await mockApi(page);
  await page.route("**/api/v1/account", route => route.fulfill({ json: { firstName: "Account", lastName: "A", email: "account-a@example.test" } }));
  await page.goto("/profile"); await page.getByRole("button", { name: "Change password", exact: true }).click();
  await page.getByRole("link", { name: "Forgot password?", exact: true }).click();
  await expect(page).toHaveURL(/\/account\/password-recovery$/);
  await expect(page.getByLabel("Registered email address")).toHaveValue("account-a@example.test");
}

test("settings fixes the registered email and uses only authenticated owner recovery endpoints", async ({ page }) => {
  await settings(page); const requests: { path: string; body: unknown; auth?: string }[] = [];
  await page.route("**/account/password/recovery/*", async route => {
    const outgoing = route.request(); const path = new URL(outgoing.url()).pathname;
    requests.push({ path, body: outgoing.postData() ? outgoing.postDataJSON() : null, auth: outgoing.headers().authorization });
    if (path.endsWith("/request")) await route.fulfill({ json: receipt });
    else if (path.endsWith("/verify")) await route.fulfill({ json: { recoveryToken: "settings-grant" } });
    else await route.fulfill({ status: 204 });
  });
  await expect(page.getByLabel("Registered email address")).toHaveAttribute("readonly", "");
  await page.getByLabel("Registered email address").evaluate((input: HTMLInputElement) => { input.value = "account-b@example.test"; });
  await page.getByRole("button", { name: "Send verification code" }).click();
  await expect(page.getByRole("button", { name: "Use another email" })).toHaveCount(0);
  await page.getByLabel("Verification code", { exact: true }).fill("123456"); await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await page.getByLabel("New password", { exact: true }).fill("RecoveredPassword1!"); await page.getByLabel("Confirm new password").fill("RecoveredPassword1!");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your password has been changed" })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeNull();
  expect(requests.map(r => r.path)).toEqual(["/api/v1/account/password/recovery/request", "/api/v1/account/password/recovery/verify", "/api/v1/account/password/recovery/reset"]);
  expect(requests[0].body).toBeNull(); expect(requests.every(r => r.auth?.startsWith("Bearer "))).toBe(true);
  expect(JSON.stringify(requests)).not.toContain("account-b@example.test");
  expect(requests[1].body).toEqual({ challengeId: receipt.challengeId, code: "123456" });
  expect(requests[2].body).toEqual({ recoveryToken: "settings-grant", newPassword: "RecoveredPassword1!", confirmNewPassword: "RecoveredPassword1!" });
  await expect(page).toHaveURL(/\/login$/);
});

test("a stale backend route reports restart guidance without clearing or revoking the session", async ({ page }) => {
  await settings(page); const before = await page.evaluate(() => sessionStorage.getItem("iges.token")); let logouts = 0; let publicRequests = 0;
  await page.route("**/auth/session/*/logout", async route => { logouts++; await route.fulfill({ status: 204 }); });
  await page.route("**/auth/forgot-password", async route => { publicRequests++; await route.fulfill({ json: receipt }); });
  await page.route("**/account/password/recovery/request", route => route.fulfill({ status: 405 }));
  await page.getByRole("button", { name: "Send verification code" }).click();
  await expect(page.getByRole("alert")).toContainText("Restart the updated backend");
  await expect(page).toHaveURL(/\/account\/password-recovery$/);
  await expect(page.getByRole("heading", { name: "Restart account recovery." })).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBe(before);
  expect(logouts).toBe(0); expect(publicRequests).toBe(0);
});

test("invalid authentication on an OTP request requires safe restart without public fallback", async ({ page }) => {
  await settings(page); let publicRequests = 0;
  await page.route("**/auth/forgot-password", async route => { publicRequests++; await route.fulfill({ json: receipt }); });
  await page.route("**/account/password/recovery/request", route => route.fulfill({ status: 401 }));
  await page.getByRole("button", { name: "Send verification code" }).click();
  await expect(page.getByRole("heading", { name: "Restart account recovery." })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Let’s sign you back in." })).toContainText("Your session has expired");
  expect(publicRequests).toBe(0);
});

test("settings resend retains its owner and cooldown without an editable email", async ({ page }) => {
  await page.clock.install(); await settings(page); let calls = 0;
  await page.route("**/account/password/recovery/request", route => { calls++; return route.fulfill({ json: { ...receipt, challengeId: `owner-${calls}` } }); });
  await page.getByRole("button", { name: "Send verification code" }).click();
  await expect(page.getByRole("button", { name: /Resend code in/ })).toBeDisabled();
  await page.clock.fastForward(61000); await page.getByRole("button", { name: "Resend code", exact: true }).click();
  expect(calls).toBe(2); await expect(page.getByLabel("Registered email address")).toHaveValue("account-a@example.test");
  await expect(page.getByLabel("Registered email address")).toHaveAttribute("readonly", "");
});

test("a delayed settings proof cannot continue after switching accounts", async ({ page }) => {
  await settings(page); await page.route("**/account/password/recovery/request", route => route.fulfill({ json: receipt }));
  let finish!: () => Promise<void>; let observed!: () => void;
  const submitted = new Promise<void>(resolve => { observed = resolve; });
  await page.route("**/account/password/recovery/verify", async route => {
    const done = new Promise<void>(resolve => { finish = async () => { await route.fulfill({ json: { recoveryToken: "stale-account-a-grant" } }); resolve(); }; });
    observed(); await done;
  });
  await page.getByRole("button", { name: "Send verification code" }).click();
  await page.getByLabel("Verification code", { exact: true }).fill("123456"); await page.getByRole("button", { name: "Verify code", exact: true }).click(); await submitted;
  const replacement = token("account-b");
  await replaceBrowserSession(page, replacement);
  await finish(); await expect(page.getByRole("heading", { name: "Restart account recovery." })).toBeVisible();
  await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBe(replacement);
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain("stale-account-a-grant");
});

test("settings session expiry explains restart and does not fall back to public verification", async ({ page }) => {
  await settings(page); await page.route("**/account/password/recovery/request", route => route.fulfill({ json: receipt }));
  await page.route("**/account/password/recovery/verify", route => route.fulfill({ status: 401 }));
  await page.getByRole("button", { name: "Send verification code" }).click();
  await page.getByLabel("Verification code", { exact: true }).fill("123456"); await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Restart account recovery." })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Let’s sign you back in." })).toContainText("Your session has expired");
  await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);
});

test("public recovery of B preserves A's browser session and does not navigate to login", async ({ page }) => {
  await seed(page, true); await mockApi(page);
  await page.route("**/auth/forgot-password", route => route.fulfill({ json: receipt }));
  await page.route("**/auth/verify-recovery-code", route => route.fulfill({ json: { recoveryToken: "public-b-grant" } }));
  await page.route("**/auth/reset-password", route => route.fulfill({ status: 204 }));
  await page.goto("/forgot-password"); const accountA = await page.evaluate(() => sessionStorage.getItem("iges.token"));
  await page.getByLabel("Email address", { exact: true }).fill("account-b@example.test");
  await page.getByRole("button", { name: "Send verification code" }).click();
  await page.getByLabel("Verification code", { exact: true }).fill("123456"); await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await page.getByLabel("New password", { exact: true }).fill("RecoveredPassword1!"); await page.getByLabel("Confirm new password").fill("RecoveredPassword1!");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "The recovered account’s password" })).toContainText("Your current account remains signed in");
  await page.waitForTimeout(2200); await expect(page).toHaveURL(/\/forgot-password$/);
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBe(accountA);
  await page.getByRole("link", { name: "Back to account settings" }).click(); await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
});
