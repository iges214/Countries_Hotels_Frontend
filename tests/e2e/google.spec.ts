import { test, expect, type Page } from "@playwright/test";
import { mockApi, replaceBrowserSession, seed, token } from "./fixtures";

async function googleFixture(page: Page) {
  await seed(page); await mockApi(page);
  await page.route("**/auth/providers", route => route.fulfill({ json: { google: { enabled: true, clientId: "iges-test.apps.googleusercontent.com" } } }));
  await page.route("https://accounts.google.com/gsi/client", route => route.fulfill({ contentType: "application/javascript", body: `
    window.google = { accounts: { id: {
      initialize: function(options) { window.__testGoogleOptions = options; },
      renderButton: function(element, options) {
        window.__testGoogleButtonOptions = options;
        const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Continue with Google';
        button.style.width = options.width + 'px';
        button.onclick = function() { const settings = window.__testGoogleOptions; settings.callback({ credential: 'test-credential-' + settings.nonce }); };
        element.replaceChildren(button);
      }
    } } };
  ` }));
  let attempts = 0;
  await page.route("**/auth/google/challenge", route => route.fulfill({ json: { attemptId: `attempt-${++attempts}`, nonce: `nonce-${attempts}`, expiresInSeconds: 300 } }));
}

test("Google registration uses nonce credential POST and the existing application token and return route", async ({ page }) => {
  await googleFixture(page); const calls: { body: unknown; authorization?: string; header?: string }[] = [];
  await page.route("**/auth/google/sign-in", async route => {
    calls.push({ body: route.request().postDataJSON(), authorization: route.request().headers().authorization, header: route.request().headers()["x-iges-google"] });
    await route.fulfill({ json: token("google-local-user") });
  });
  await page.goto("/register?returnTo=%2Fprofile");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page).toHaveURL(/\/profile$/);
  expect(calls).toEqual([{ body: { attemptId: "attempt-1", credential: "test-credential-nonce-1" }, authorization: undefined, header: "1" }]);
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeTruthy();
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain("test-credential");
  expect(page.url()).not.toContain("token");
});

test("Google login keeps the existing linked user's application identity", async ({ page }) => {
  await googleFixture(page);
  await page.route("**/auth/google/sign-in", route => route.fulfill({ json: token("existing-local-id") }));
  await page.goto("/login?returnTo=%2Fprofile");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page).toHaveURL(/\/profile$/);
  expect(await page.evaluate(() => JSON.parse(atob(sessionStorage.getItem("iges.token")!.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub)).toBe("existing-local-id");
});

test("a matching email requires explicit linking and does not silently authenticate", async ({ page }) => {
  await googleFixture(page); let links = 0;
  await page.route("**/account/google/link", async route => { links++; await route.fulfill({ status: 204 }); });
  await page.route("**/auth/google/sign-in", route => route.fulfill({ status: 409, json: { detail: "Use your existing sign-in method, then connect Google from account settings." } }));
  await page.goto("/register"); await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByRole("alert")).toContainText("connect Google from account settings");
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeNull(); expect(links).toBe(0);
});

test("third-party Google email verification goes to the existing inbox screen without a session", async ({ page }) => {
  await googleFixture(page);
  await page.route("**/auth/google/sign-in", route => route.fulfill({ json: { verificationRequired: true } }));
  await page.goto("/register"); await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox." })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeNull();
});

test("expired or replayed Google attempts require a new challenge", async ({ page }) => {
  await googleFixture(page); const calls: any[] = [];
  await page.route("**/auth/google/sign-in", async route => {
    calls.push(route.request().postDataJSON());
    if (calls.length === 1) await route.fulfill({ status: 400, json: { detail: "Google sign-in could not be verified. Please start again." } });
    else await route.fulfill({ json: token() });
  });
  await page.goto("/login?returnTo=%2Fprofile"); await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByRole("alert")).toContainText("Please start again");
  await page.getByRole("button", { name: "Try Google again" }).click();
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page).toHaveURL(/\/profile$/);
  expect(calls.map(call => call.attemptId)).toEqual(["attempt-1", "attempt-2"]);
});

test("Google failure leaves password sign-in available without automatic fallback authentication", async ({ page }) => {
  await googleFixture(page);
  await page.route("**/auth/google/sign-in", route => route.fulfill({ status: 503, json: { detail: "Google unavailable" } }));
  await page.goto("/login?returnTo=%2Fprofile"); await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByRole("alert")).toBeVisible(); expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeNull();
  await page.getByLabel("Email address", { exact: true }).fill("owner@example.test"); await page.getByLabel("Password", { exact: true }).fill("OriginalPassword1!");
  await page.getByRole("button", { name: "Sign in & continue" }).click();
  await expect(page).toHaveURL(/\/profile$/);
});

test("Google-only account has explicit Set password with fresh Google proof and no current-password or public recovery shortcut", async ({ page }) => {
  await googleFixture(page); await seed(page, true); const setups: unknown[] = [];
  await page.route("**/account/security", route => route.fulfill({ json: { hasPassword: false, googleLinked: true } }));
  await page.route("**/account/password/setup-challenge", route => route.fulfill({ json: { attemptId: "setup-attempt", nonce: "setup-nonce" } }));
  await page.route("**/account/password/setup", async route => { setups.push(route.request().postDataJSON()); await route.fulfill({ status: 204 }); });
  await page.goto("/profile"); await page.getByRole("button", { name: "Change password", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Set a password" })).toBeVisible(); await expect(page.getByLabel("Current password", { exact: true })).toHaveCount(0);
  await page.getByLabel("New password", { exact: true }).fill("AddedPassword1!"); await page.getByLabel("Confirm new password").fill("AddedPassword1!");
  await page.getByRole("button", { name: "Set password with Google" }).click();
  expect(setups).toHaveLength(0); await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fprofile$/);
  expect(setups).toEqual([{ attemptId: "setup-attempt", credential: "test-credential-setup-nonce", newPassword: "AddedPassword1!", confirmNewPassword: "AddedPassword1!" }]);
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeNull();
  await expect(page.locator(".auth-form").getByRole("status")).toContainText("Password added successfully");
});

async function passwordSetup(page: Page) {
  await googleFixture(page); await seed(page, true);
  await page.route("**/account/security", route => route.fulfill({ json: { hasPassword: false, googleLinked: true } }));
  let challenge = 0;
  await page.route("**/account/password/setup-challenge", route => route.fulfill({ json: { attemptId: `setup-${++challenge}`, nonce: `setup-nonce-${challenge}` } }));
  await page.goto("/profile"); await page.getByRole("button", { name: "Change password", exact: true }).click();
  await page.getByLabel("New password", { exact: true }).fill("AddedPassword1!");
  await page.getByLabel("Confirm new password").fill("AddedPassword1!");
  await page.getByRole("button", { name: "Set password with Google" }).click();
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
}

test("Google buttons use Continue with Google consistently on signup and login", async ({ page }) => {
  await googleFixture(page);
  for (const path of ["/register", "/login"]) {
    await page.goto(path); await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
    expect(await page.evaluate(() => (window as any).__testGoogleButtonOptions.text)).toBe("continue_with");
  }
});

test("a cancelled password setup ignores late Google credentials and preserves the session", async ({ page }) => {
  await passwordSetup(page); let writes = 0;
  await page.route("**/account/password/setup", async route => { writes++; await route.fulfill({ status: 204 }); });
  await page.evaluate(() => { (window as any).__abandonedCallback = (window as any).__testGoogleOptions.callback; });
  await page.getByRole("button", { name: "Back to account security" }).click();
  await page.evaluate(() => (window as any).__abandonedCallback({ credential: "late-cancelled-proof" }));
  await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
  expect(writes).toBe(0); expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeTruthy();
  await expect(page).toHaveURL(/\/profile$/);
});

test("failed password reauthentication stays in setup and retries with a fresh challenge", async ({ page }) => {
  await passwordSetup(page); const attempts: string[] = []; let logins = 0;
  await page.route("**/auth/google/sign-in", async route => { logins++; await route.fulfill({ json: token("wrong-flow") }); });
  await page.route("**/account/password/setup", async route => {
    attempts.push(route.request().postDataJSON().attemptId);
    await route.fulfill({ status: 400, json: { detail: "Google sign-in could not be verified. Please start again." } });
  });
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByRole("alert")).toContainText("Please start again");
  await expect(page).toHaveURL(/\/profile$/); expect(logins).toBe(0);
  await page.getByRole("button", { name: "Try Google again" }).click();
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect.poll(() => attempts.length).toBe(2); expect(attempts).toEqual(["setup-1", "setup-2"]);
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeTruthy();
});

test("an expired session during setup explains expiry and never falls back to Google login", async ({ page }) => {
  await passwordSetup(page); let logins = 0;
  await page.route("**/auth/google/sign-in", async route => { logins++; await route.fulfill({ json: token() }); });
  await page.route("**/account/password/setup", route => route.fulfill({ status: 401, json: { detail: "Session expired" } }));
  await page.getByRole("button", { name: "Continue with Google" }).click();
  const dialog = page.getByRole("dialog", { name: "Let’s sign you back in." });
  await expect(dialog).toContainText("Your session has expired");
  expect(logins).toBe(0); await expect(page).toHaveURL(/\/profile$/);
  await dialog.getByRole("link", { name: "Sign in again" }).click();
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fprofile$/);
});

test("password setup cannot use a Google callback after the initiating session was replaced", async ({ page }) => {
  await passwordSetup(page); let writes = 0; const replacement = token("owner");
  await page.route("**/account/password/setup", async route => { writes++; await route.fulfill({ status: 204 }); });
  await replaceBrowserSession(page, replacement);
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByRole("alert")).toContainText("session changed");
  expect(writes).toBe(0); expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBe(replacement);
});

test("a Google popup opened before a newer sign-in cannot replace that session", async ({ page }) => {
  await googleFixture(page); let logins = 0; const replacement = token("newer-account");
  await page.route("**/auth/google/sign-in", async route => { logins++; await route.fulfill({ json: token("google-account") }); });
  await page.goto("/login"); await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await replaceBrowserSession(page, replacement);
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByRole("alert")).toContainText("session changed");
  expect(logins).toBe(0); expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBe(replacement);
});

test("a delayed password setup response never signs out a replacement session", async ({ page }) => {
  await passwordSetup(page); const replacement = token("owner");
  let complete!: () => Promise<void>; let received!: () => void;
  const submitted = new Promise<void>(resolve => { received = resolve; });
  await page.route("**/account/password/setup", async route => {
    const completed = new Promise<void>(resolve => {
      complete = async () => { await route.fulfill({ status: 204 }); resolve(); };
    });
    received(); await completed;
  });
  await page.getByRole("button", { name: "Continue with Google" }).click(); await submitted;
  await expect(page.getByRole("button", { name: "Back to account security" })).toBeDisabled();
  await replaceBrowserSession(page, replacement);
  await complete();
  await expect(page.getByRole("alert")).toContainText("session changed");
  await expect(page).toHaveURL(/\/profile$/);
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBe(replacement);
});

test("secure linking verifies the local password before Google and preserves the application session", async ({ page }) => {
  await googleFixture(page); await seed(page, true); let linked = false; const challenges: unknown[] = [];
  await page.route("**/account/security", route => route.fulfill({ json: { hasPassword: true, googleLinked: linked } }));
  await page.route("**/account/google/challenge", async route => { challenges.push(route.request().postDataJSON()); await route.fulfill({ json: { attemptId: "link-attempt", nonce: "link-nonce" } }); });
  await page.route("**/account/google/link", async route => { linked = true; await route.fulfill({ status: 204 }); });
  await page.goto("/profile"); await page.getByRole("button", { name: "Change password", exact: true }).click();
  const panel = page.locator(".account-security-panel");
  await panel.getByLabel("Current password").fill("OriginalPassword1!");
  await panel.getByRole("button", { name: "Verify password to connect Google" }).click();
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page.getByText("Google is connected. You can sign in with Google or your password.")).toBeVisible();
  expect(challenges).toEqual([{ currentPassword: "OriginalPassword1!" }]); expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeTruthy();
});

test("Google signup fits a 320px viewport", async ({ page }) => {
  await googleFixture(page); await page.setViewportSize({ width: 320, height: 844 }); await page.goto("/register");
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible(); await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
