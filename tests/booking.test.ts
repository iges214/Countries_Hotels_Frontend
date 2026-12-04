import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearAttempt, loadAttempt, newBookingInput, persistAttempt } from "../src/bookingAttempts";

const details = { hotelId: 1, checkIn: "2027-01-01", checkOut: "2027-01-03", guests: 2, rooms: 1, roomIds: [1], expectedTotal: 200 };

describe("booking submission identity", () => {
  it("gives intentional new attempts distinct UUIDs without mutating the reviewed selection", () => {
    const first = newBookingInput(details), next = newBookingInput(details);
    expect(first.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(next.requestId).not.toBe(first.requestId);
    first.roomIds.push(2);
    expect(details.roomIds).toEqual([1]);
  });
  it("restores the exact identity, quote and payload after reload and isolates the account", () => {
    const values = new Map<string, string>();
    const storage = { setItem: (key: string, value: string) => { values.set(key, value); }, getItem: (key: string) => values.get(key) ?? null };
    const attempt = { userId: "owner", input: newBookingInput(details), baseline: [], started: Date.now() };
    persistAttempt(attempt, storage);
    expect(loadAttempt("owner", storage)).toEqual(attempt);
    expect(loadAttempt("other", storage)).toBeNull();
    expect(loadAttempt(undefined, storage)).toBeNull();
  });
  it("fails persistence rather than allowing an unrecoverable request identity", () => {
    const storage = { getItem: () => null, setItem: () => { throw new Error("Storage blocked"); } };
    expect(() => persistAttempt({ userId: "owner", input: newBookingInput(details), baseline: [], started: 1 }, storage)).toThrow("Storage blocked");
  });
  it("preserves legacy uncertain attempts without inventing a new key", () => {
    const old = { userId: "owner", input: details, baseline: [4], started: 1 };
    expect(loadAttempt("owner", { getItem: () => JSON.stringify(old) })).toEqual(old);
    expect(loadAttempt("owner", { getItem: () => "invalid JSON" })).toBeNull();
  });
  it("retains each account's pending identity across account changes and clears only its owner", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    const first = { userId: "first", input: newBookingInput(details), baseline: [], started: 1 };
    const second = { userId: "second", input: newBookingInput(details), baseline: [], started: 2 };
    persistAttempt(first, storage);
    persistAttempt(second, storage);
    expect(loadAttempt("first", storage)).toEqual(first);
    expect(loadAttempt("second", storage)).toEqual(second);
    clearAttempt("first", storage);
    expect(loadAttempt("first", storage)).toBeNull();
    expect(loadAttempt("second", storage)).toEqual(second);
  });
});

describe("booking API contract", () => {
  beforeEach(() => {
    vi.resetModules();
    const values = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
    vi.stubGlobal("location", { search: "" });
    vi.stubGlobal("window", new EventTarget());
  });
  async function client() {
    const { api, setToken } = await import("../src/api");
    setToken("x." + btoa(JSON.stringify({ sub: "owner", exp: Math.floor(Date.now() / 1000) + 3600 })) + ".x");
    return api;
  }
  it("reuses the same create body after network failure and uses owner-scoped request lookup", async () => {
    const input = newBookingInput(details);
    const fetch = vi.fn().mockRejectedValueOnce(new TypeError("Network failed"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 7, status: "Pending", rowVersion: "AAAAAAAAAAE=" })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 7, status: "Pending", rowVersion: "AAAAAAAAAAE=" })));
    vi.stubGlobal("fetch", fetch);
    const api = await client();
    await expect(api.create(input)).rejects.toMatchObject({ status: 0 });
    expect(fetch).toHaveBeenCalledTimes(1); // No automatic mutation retry.
    await expect(api.create(input)).resolves.toMatchObject({ id: 7, status: "Pending" });
    expect(fetch.mock.calls[0][1].body).toBe(fetch.mock.calls[1][1].body);
    await api.bookingRequest(1, input.requestId);
    expect(fetch.mock.calls[2][0]).toContain(`/branches/1/bookings/requests/${input.requestId}`);
    expect(fetch.mock.calls[2][1].headers.Authorization).toContain("Bearer ");
  });
  it("sends the opaque rowversion and leaves stale conflicts for user review without retrying", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 409, detail: "This reservation changed since you opened it." }), { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    const api = await client();
    await expect(api.update(1, 7, { checkIn: details.checkIn, checkOut: details.checkOut, guests: 2, rooms: 1, roomIds: [1], rowVersion: "AAAAAAAAAAE=" })).rejects.toMatchObject({ status: 409 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ rowVersion: "AAAAAAAAAAE=" });
  });
});
