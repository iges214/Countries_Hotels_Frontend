import { test, expect } from "./backend-fixture";

test("React Google registration and fresh-proof password setup use real backend Identity and session revocation", async ({ page, request }) => {
  test.setTimeout(90000); const origin = "http://127.0.0.1:5199";
  await page.route("https://example.com/**", route => route.abort());
  await page.route("**/api/v1/**", async route => { const response = await route.fetch({ url: route.request().url().replace("http://127.0.0.1:5173", origin) }); await route.fulfill({ response }); });
  await page.route("https://accounts.google.com/gsi/client", route => route.fulfill({ contentType: "application/javascript", body: `
    window.google = { accounts: { id: {
      initialize: function(options) { window.__googleTest = options; },
      renderButton: function(element) { const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Continue with Google'; button.onclick = function() { const options = window.__googleTest; options.callback({ credential: 'harness:' + options.nonce }); }; element.replaceChildren(button); }
    } } };
  ` }));
  const initialChallenge = page.waitForResponse(response => response.url().endsWith("/api/v1/auth/google/challenge") && response.request().method() === "POST");
  await page.goto("/register?returnTo=%2Fprofile");
  expect((await initialChallenge).status()).toBe(200);
  await expect(page.locator(".site-loader")).toHaveCount(0); await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page).toHaveURL(/\/profile$/);
  const previousToken = (await page.evaluate(() => sessionStorage.getItem("iges.token")))!;
  const security = await request.get(origin + "/api/v1/account/security", { headers: { Authorization: "Bearer " + previousToken } });
  expect(await security.json()).toEqual({ hasPassword: false, googleLinked: true });
  const originalUser = JSON.parse(Buffer.from(previousToken.split(".")[1], "base64url").toString()).sub;
  const passwordWrites: any[] = [];
  page.on("request", outgoing => {
    if (outgoing.url().endsWith("/account/password/setup")) passwordWrites.push(outgoing.postDataJSON());
  });
  await page.getByRole("button", { name: "Change password", exact: true }).click();
  await page.getByLabel("New password", { exact: true }).fill("GoogleLocalPassword1!"); await page.getByLabel("Confirm new password").fill("GoogleLocalPassword1!");
  await page.getByRole("button", { name: "Set password with Google" }).click();
  await expect(page.getByText("Your password has not been created yet.", { exact: false })).toBeVisible();
  expect(passwordWrites).toHaveLength(0);
  expect(await (await request.get(origin + "/api/v1/account/security", { headers: { Authorization: "Bearer " + previousToken } })).json()).toEqual({ hasPassword: false, googleLinked: true });
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fprofile$/);
  await expect(page.locator(".auth-form").getByRole("status")).toContainText("Password added successfully");
  expect(passwordWrites).toHaveLength(1); expect(passwordWrites[0].credential).toMatch(/^harness:/);
  expect((await request.get(origin + "/api/v1/account", { headers: { Authorization: "Bearer " + previousToken } })).status()).toBe(401);
  await page.getByLabel("Email address", { exact: true }).fill("google-browser@gmail.com"); await page.getByLabel("Password", { exact: true }).fill("GoogleLocalPassword1!");
  await page.getByRole("button", { name: "Sign in & continue" }).click(); await expect(page).toHaveURL(/\/profile$/);
  await page.getByRole("button", { name: "Change password", exact: true }).click();
  await page.getByLabel("Current password", { exact: true }).fill("GoogleLocalPassword1!");
  await page.getByLabel("New password", { exact: true }).fill("ChangedGooglePassword1!");
  await page.getByLabel("Confirm new password", { exact: true }).fill("ChangedGooglePassword1!");
  await page.locator("form.profile-form").getByRole("button", { name: "Change password", exact: true }).click();
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fprofile$/);
  await expect(page.getByRole("status").filter({ hasText: "Password updated." })).toBeVisible();
  // Continue with Google on registration signs the linked user in again.
  await page.goto("/register?returnTo=%2Fprofile"); await expect(page.locator(".site-loader")).toHaveCount(0);
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page).toHaveURL(/\/profile$/);
  const returnedUser = await page.evaluate(() => JSON.parse(atob(sessionStorage.getItem("iges.token")!.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub);
  expect(returnedUser).toBe(originalUser);
  await page.getByRole("button", { name: "Change password", exact: true }).click();
  await expect(page.getByLabel("Current password", { exact: true })).toBeVisible();
});
