import type { BookingInput } from "./types";

export interface BookingAttempt {
  userId: string;
  // Older saved attempts did not have an identity. Never invent a key for a
  // request that might already have committed; reconcile those by owner history.
  input: Omit<BookingInput, "requestId"> & { requestId?: string };
  baseline: number[];
  started: number;
}

export function newBookingInput(input: Omit<BookingInput, "requestId">): BookingInput {
  return { ...input, roomIds: [...input.roomIds], requestId: crypto.randomUUID() };
}

const accountKey = (userId: string) => "iges.attempt." + encodeURIComponent(userId);

export function persistAttempt(attempt: BookingAttempt, storage: Pick<Storage, "getItem" | "setItem"> = sessionStorage) {
  // Persist BEFORE sending a write. A reload must not lose the identity of an
  // operation whose response was lost. Storage failures must stop submission.
  const previous = storage.getItem("iges.attempt");
  if (previous) {
    let legacy: BookingAttempt | undefined;
    try { legacy = JSON.parse(previous); } catch { /* Invalid old storage is not a submitted request. */ }
    if (legacy?.userId && legacy.userId !== attempt.userId)
      storage.setItem(accountKey(legacy.userId), previous);
  }
  const serialized = JSON.stringify(attempt);
  storage.setItem(accountKey(attempt.userId), serialized);
  storage.setItem("iges.attempt", serialized);
}

export function clearAttempt(userId: string, storage: Pick<Storage, "getItem" | "removeItem"> = sessionStorage) {
  try {
    storage.removeItem(accountKey(userId));
    const active = JSON.parse(storage.getItem("iges.attempt") || "null") as BookingAttempt | null;
    if (active?.userId === userId) storage.removeItem("iges.attempt");
  } catch { /* A retained identity can still be reconciled safely on the next visit. */ }
}

export function loadAttempt(userId?: string, storage: Pick<Storage, "getItem"> = sessionStorage): BookingAttempt | null {
  try {
    if (!userId) return null;
    const value = JSON.parse(storage.getItem(accountKey(userId)) || storage.getItem("iges.attempt") || "null") as BookingAttempt | null;
    if (!userId || value?.userId !== userId || !value.input || !Array.isArray(value.input.roomIds) || !Array.isArray(value.baseline)) return null;
    return value;
  } catch { return null; }
}
