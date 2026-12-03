import { test, expect, type Page } from "@playwright/test";
import { mockApi, seed } from "./fixtures";

const receipt = { challengeId: "8d59d79a-fc46-4876-8481-c877a347bc16", resendAfterSeconds: 60, expiresInSeconds: 600 };
async function requestCode(page: Page) {
  await page.goto("/forgot-password");
  await page.getByLabel("Email address", { exact: true }).fill("guest+otp@example.test");
  await page.getByRole("button", { name: "Send verification code" }).click();
  await expect(page.getByLabel("Verification code", { exact: true })).toBeVisible();
}
test.beforeEach(async ({ page }) => {
  await seed(page); await mockApi(page);
  await page.route("**/auth/forgot-password", route => route.fulfill({ json: receipt }));
});

test("email validation and generic code request do not authenticate or reveal account existence", async ({ page }) => {
  const requests: { body: unknown; authorization?: string }[] = [];
  await page.route("**/auth/forgot-password", async route => {
    requests.push({ body: route.request().postDataJSON(), authorization: route.request().headers().authorization });
    await route.fulfill({ json: receipt });
  });
  await page.goto("/forgot-password");
  await page.getByLabel("Email address", { exact: true }).fill("invalid");
  await page.getByRole("button", { name: "Send verification code" }).click();
  await expect(page.getByRole("alert")).toContainText("Enter a valid email address.");
  expect(requests).toHaveLength(0);
  await page.getByLabel("Email address", { exact: true }).fill("guest+otp@example.test");
  await page.getByRole("button", { name: "Send verification code" }).click();
  await expect(page.getByRole("status").filter({ hasText: "If this address is eligible" })).toBeVisible();
  expect(requests).toEqual([{ body: { email: "guest+otp@example.test" }, authorization: undefined }]);
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeNull();
  await expect(page.getByRole("button", { name: /Resend code in/ })).toBeDisabled();
});

test("OTP verification precedes password reset, enforces password confirmation and sends only recovery authorization", async ({ page }) => {
  const verification: unknown[] = []; const resets: unknown[] = [];
  await page.route("**/auth/verify-recovery-code", async route => {
    verification.push(route.request().postDataJSON());
    await route.fulfill({ json: { recoveryToken: "single-use-test-grant", expiresInSeconds: 300 } });
  });
  await page.route("**/auth/reset-password", async route => { resets.push(route.request().postDataJSON()); await route.fulfill({ status: 204 }); });
  await requestCode(page);
  await page.getByLabel("Verification code", { exact: true }).fill("123");
  await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Enter the six-digit verification code.");
  expect(verification).toHaveLength(0);
  await page.getByLabel("Verification code", { exact: true }).fill("012345");
  await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
  expect(verification).toEqual([{ challengeId: receipt.challengeId, code: "012345" }]);
  await page.getByLabel("New password", { exact: true }).fill("weak");
  await page.getByLabel("Confirm new password").fill("weak");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Use at least 6 characters");
  await page.getByLabel("New password", { exact: true }).fill("RecoveredPassword1!");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Your new passwords do not match.");
  expect(resets).toHaveLength(0);
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain("single-use-test-grant");
  await page.getByLabel("Confirm new password").fill("RecoveredPassword1!");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  expect(resets).toEqual([{ recoveryToken: "single-use-test-grant", newPassword: "RecoveredPassword1!", confirmNewPassword: "RecoveredPassword1!" }]);
  await expect(page.getByRole("status").filter({ hasText: "Your password has been changed" })).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
});

test("resend cooldown replaces the challenge and incorrect or expired codes cannot advance the form", async ({ page }) => {
  await page.clock.install(); let requests = 0;
  await page.route("**/auth/forgot-password", async route => { requests++; await route.fulfill({ json: { ...receipt, challengeId: "challenge-" + requests } }); });
  const attempts: unknown[] = [];
  await page.route("**/auth/verify-recovery-code", async route => { attempts.push(route.request().postDataJSON()); await route.fulfill({ status: 400, json: { detail: "The code is incorrect or expired." } }); });
  await requestCode(page);
  await expect(page.getByRole("button", { name: /Resend code in/ })).toBeDisabled();
  await page.clock.fastForward(61000);
  await page.getByRole("button", { name: "Resend code", exact: true }).click();
  expect(requests).toBe(2);
  await page.getByLabel("Verification code", { exact: true }).fill("999999");
  await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("incorrect or expired");
  expect(attempts).toEqual([{ challengeId: "challenge-2", code: "999999" }]);
  await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);
});

test("rate limits and expired recovery authorization remain visible without false success", async ({ page }) => {
  let reject = true;
  await page.route("**/auth/verify-recovery-code", async route => {
    if (reject) await route.fulfill({ status: 429, headers: { "Retry-After": "60" }, json: { detail: "Please wait before trying again." } });
    else await route.fulfill({ json: { recoveryToken: "expired-grant", expiresInSeconds: 300 } });
  });
  await page.route("**/auth/reset-password", route => route.fulfill({ status: 400, json: { detail: "Recovery authorization is invalid or expired. Verify a new code to continue." } }));
  await requestCode(page); await page.getByLabel("Verification code", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Please wait");
  reject = false; await page.getByRole("button", { name: "Verify code", exact: true }).click();
  await page.getByLabel("New password", { exact: true }).fill("RecoveredPassword1!"); await page.getByLabel("Confirm new password").fill("RecoveredPassword1!");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("invalid or expired");
  await page.getByRole("button", { name: "Request a new code" }).click();
  await expect(page.getByLabel("Email address", { exact: true })).toBeVisible();
});

test("legacy reset URLs cannot bypass OTP and secret query strings are removed", async ({ page }) => {
  await page.goto("/reset-password?email=owner@example.test&token=old-secret-token");
  await expect(page.getByText("Password recovery now uses an email verification code.", { exact: false })).toBeVisible();
  await expect(page).toHaveURL(/\/reset-password$/);
  await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Email address", { exact: true })).toBeVisible();
});

test("OTP screens fit a phone viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await requestCode(page); await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.screenshot({ path: "../output/authentication-20261129/otp-mobile.png", fullPage: true });
});
