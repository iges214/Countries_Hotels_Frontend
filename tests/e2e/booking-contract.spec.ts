import { expect, test } from "@playwright/test";
import { booking, mockApi, pageOf, replaceBrowserSession, room, seed, token } from "./fixtures";

test.beforeEach(async ({ page }) => { await seed(page, true); await mockApi(page); });

async function review(page: import("@playwright/test").Page) {
  await page.goto("/booking");
  await page.getByRole("button", { name: "Select room", exact: true }).first().click();
  await page.getByRole("button", { name: "Continue to review" }).click();
  await page.getByRole("button", { name: "Submit reservation", exact: true }).click();
}

test("double submission persists one identity before sending and creates one reservation", async ({ page }) => {
  let posts = 0;
  let input: Record<string, unknown> = {};
  let release!: () => void;
  await page.route("**/api/v1/branches/1/bookings**", async route => {
    if (route.request().method() !== "POST") { await route.fulfill({ json: pageOf([booking]) }); return; }
    posts++;
    input = route.request().postDataJSON();
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: booking });
  });
  await review(page);
  await page.getByRole("dialog").getByRole("button", { name: "Submit reservation", exact: true }).evaluate(button => {
    (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click();
  });
  await expect.poll(() => posts).toBe(1);
  expect(input.requestId).toMatch(/^[0-9a-f-]{36}$/i);
  expect(input.expectedTotal).toBe(110000);
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem("iges.attempt")!));
  expect(saved.input.requestId).toBe(input.requestId);
  release();
  await expect(page).toHaveURL(/confirmation\/1\/41/);
  expect(posts).toBe(1);
  expect(await page.evaluate(() => sessionStorage.getItem("iges.attempt"))).toBeNull();
});

test("lost response, reload and explicit retry keep the identical request identity and payload", async ({ page }) => {
  const bodies: string[] = [];
  await page.route("**/api/v1/branches/1/bookings**", async route => {
    if (route.request().url().includes("/requests/")) {
      await route.fulfill({ status: 404, json: { status: 404, detail: "Booking request not found." } }); return;
    }
    if (route.request().method() === "POST") {
      bodies.push(route.request().postData()!);
      if (bodies.length === 1) await route.abort("failed");
      else await route.fulfill({ json: booking });
    } else await route.fulfill({ json: pageOf([]) });
  });
  await review(page);
  await page.getByRole("dialog").getByRole("button", { name: "Submit reservation", exact: true }).click();
  await expect(page.getByRole("button", { name: "Retry the same reservation" })).toBeVisible();
  expect(bodies).toHaveLength(1);
  await page.reload();
  await expect(page.getByRole("button", { name: "Retry the same reservation" })).toBeVisible();
  await page.getByRole("button", { name: "Retry the same reservation" }).click();
  await expect(page).toHaveURL(/confirmation\/1\/41/);
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toBe(bodies[0]);
});

test("a stale edit loads the latest booking for review without overwriting it", async ({ page }) => {
  let writes = 0;
  const current = { ...booking, rowVersion: "AAAAAAAAAAI=", checkOut: "2027-04-14", totalPrice: 220000 };
  await page.route("**/api/v1/branches/1/bookings**", async route => {
    if (route.request().method() === "PUT") {
      writes++;
      expect(route.request().postDataJSON().rowVersion).toBe(booking.rowVersion);
      await route.fulfill({ status: 409, json: { status: 409, detail: "This reservation changed since you opened it. Review its latest details before saving again." } });
    } else await route.fulfill({ json: pageOf([writes ? current : booking]) });
  });
  await page.goto("/my-bookings/1/41/edit");
  await page.getByLabel("Check-out", { exact: true }).fill("2027-04-13");
  await page.getByRole("button", { name: "Review changes" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("alert")).toContainText("Your changes were not saved");
  await expect(page.getByLabel("Check-out", { exact: true })).toHaveValue(current.checkOut);
  expect(writes).toBe(1);
  // A later intentional change is reviewed and sent using the refreshed version.
  await page.route("**/api/v1/branches/1/bookings/41", async route => {
    writes++;
    expect(route.request().postDataJSON().rowVersion).toBe(current.rowVersion);
    await route.fulfill({ json: { ...current, ...route.request().postDataJSON(), rowVersion: "AAAAAAAAAAM=" } });
  });
  await page.getByLabel("Check-out", { exact: true }).fill("2027-04-15");
  await page.getByRole("button", { name: "Review changes" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(/my-bookings\/1\/41$/);
  expect(writes).toBe(2);
});


test("changing accounts during room revalidation cannot create a reservation for the replacement account", async ({ page }) => {
  let checks = 0, posts = 0;
  let release!: () => void;
  await page.route("**/api/v1/branches/1/rooms/1?*", async route => {
    checks++;
    if (checks === 2) await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: room() });
  });
  await page.route("**/api/v1/branches/1/bookings", async route => {
    if (route.request().method() === "POST") posts++;
    await route.fulfill({ json: booking });
  });
  await review(page);
  const finished = page.waitForResponse(response => response.url().includes("/branches/1/rooms/1?"));
  await page.getByRole("dialog").getByRole("button", { name: "Submit reservation", exact: true }).click();
  await expect.poll(() => checks).toBe(2);
  await replaceBrowserSession(page, token("replacement-account"));
  release();
  expect((await finished).status()).toBe(200);
  await expect(page.getByRole("button", { name: "Continue to review", exact: true })).toBeEnabled();
  expect(posts).toBe(0);
  expect(await page.evaluate(() => sessionStorage.getItem("iges.attempt"))).toBeNull();
  await expect(page).toHaveURL(/\/booking$/);
});
