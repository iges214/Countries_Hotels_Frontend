import { test, expect } from "@playwright/test";
import { mockApi, seed } from "./fixtures";

test.beforeEach(async ({ page }) => { await seed(page); await mockApi(page); });

test("opening a verification link never submits confirmation; a deliberate POST shows success", async ({ page }) => {
  const submissions: unknown[] = [];
  await page.route("**/auth/confirm-email", async route => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers().authorization).toBeUndefined();
    submissions.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.goto("/verify-email#userId=guest-id&token=protected_token-123");
  await expect(page.getByRole("button", { name: "Verify email", exact: true })).toBeVisible();
  expect(submissions).toHaveLength(0);
  await page.getByRole("button", { name: "Verify email", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your email has been verified" })).toBeVisible();
  expect(submissions).toEqual([{ userId: "guest-id", token: "protected_token-123" }]);
  await expect(page).toHaveURL(/\/verify-email$/);
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeNull();
  await page.getByRole("main").getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fbooking$/);
});

test("expired or incomplete links offer resend without claiming confirmation", async ({ page }) => {
  let posts = 0;
  await page.route("**/auth/confirm-email", async route => {
    posts++;
    await route.fulfill({ status: 400, json: { detail: "This verification link is invalid or has expired. Request a fresh link to continue." } });
  });
  await page.goto("/verify-email#userId=guest");
  await expect(page.getByRole("alert")).toContainText("incomplete");
  expect(posts).toBe(0);
  await page.goto("/verify-email#userId=guest&token=expired");
  await page.getByRole("button", { name: "Verify email", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("invalid or has expired");
  await expect(page.getByRole("link", { name: "Request a fresh link", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your email is verified." })).toHaveCount(0);
});

test("resend validates email, prevents duplicate submissions, and returns neutral confirmation", async ({ page }) => {
  const bodies: unknown[] = [];
  await page.route("**/auth/resend-verification", async route => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.goto("/resend-verification?returnTo=https%3A%2F%2Fevil.test");
  await page.getByRole("button", { name: "Send verification email" }).click();
  await expect(page.getByRole("alert")).toHaveText("Enter a valid email address.");
  expect(bodies).toHaveLength(0);
  await page.getByLabel("Email address", { exact: true }).fill("guest+verify@example.test");
  await page.getByRole("button", { name: "Send verification email" }).click();
  await expect(page.getByRole("status").filter({ hasText: "If this account needs verification" })).toBeVisible();
  expect(bodies).toEqual([{ email: "guest+verify@example.test" }]);
  await expect(page.getByRole("link", { name: "Back to sign in", exact: true })).toHaveAttribute("href", "/login?returnTo=%2Fbooking");
});

test("registration requiring verification goes to inbox without authenticating", async ({ page }) => {
  await page.route("**/auth/register", route => route.fulfill({ status: 200, json: { verificationRequired: true } }));
  await page.goto("/register?returnTo=%2Fprofile");
  await page.getByLabel("First name", { exact: true }).fill("Ada");
  await page.getByLabel("Last name", { exact: true }).fill("Guest");
  await page.getByLabel("Email address", { exact: true }).fill("guest@example.test");
  await page.getByLabel("Password", { exact: true }).fill("ValidPassword1!");
  await page.getByLabel("Confirm password", { exact: true }).fill("ValidPassword1!");
  await page.getByRole("button", { name: /Create/ }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox." })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("iges.token"))).toBeNull();
  await expect(page.getByRole("link", { name: "Back to sign in", exact: true })).toHaveAttribute("href", "/login?returnTo=%2Fprofile");
});

test("login explains confirmation only when backend requires it and rate limits are shown", async ({ page }) => {
  await page.route("**/auth/login", route => route.fulfill({ status: 403, json: { code: "email_confirmation_required", detail: "Verify your email before signing in." } }));
  await page.goto("/login");
  await page.getByLabel("Email address", { exact: true }).fill("guest@example.test");
  await page.getByLabel("Password", { exact: true }).fill("ValidPassword1!");
  await page.getByRole("button", { name: "Sign in & continue" }).click();
  await page.getByRole("link", { name: "Request a fresh verification email" }).click();
  await page.route("**/auth/resend-verification", route => route.fulfill({ status: 429, headers: { "Retry-After": "60" }, json: { detail: "Please wait before trying again." } }));
  await page.getByLabel("Email address", { exact: true }).fill("guest@example.test");
  await page.getByRole("button", { name: "Send verification email" }).click();
  await expect(page.getByRole("alert")).toContainText("Please wait");
});
