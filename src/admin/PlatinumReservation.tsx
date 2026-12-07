import { useRef, useState } from "react";
import { request, allPages } from "../api";
import { useData } from "../hooks";
import type { AdminBooking } from "./api";
import { today, addDays, money, nights } from "../stay";
import type { Room, Booking } from "../types";
import { Card } from "./ui";

export function PlatinumReservation({
  branchId,
  zone,
  saved,
  existing,
}: {
  branchId: number;
  zone: string;
  saved: () => void;
  existing?: AdminBooking;
}) {
  const access = useData(
    () =>
      request<{ allowed: boolean }>(
        `/branches/${branchId}/admin/platinum-access`,
        {},
        true,
      ),
    [branchId],
  );
  const [start, setStart] = useState(
    existing?.checkIn ?? addDays(today(zone), 1),
  );
  const [end, setEnd] = useState(existing?.checkOut ?? addDays(today(zone), 2));
  const [email, setEmail] = useState(existing?.guestEmail ?? "");
  const declared =
    existing &&
    existing.assignments.length === existing.rooms &&
    existing.assignments.every((r) => r.adults != null && r.children != null);
  const [adults, setAdults] = useState<number | "">(
    existing
      ? declared
        ? existing.assignments.reduce((n, r) => n + r.adults!, 0)
        : ""
      : 2,
  );
  const [children, setChildren] = useState<number | "">(
    existing
      ? declared
        ? existing.assignments.reduce((n, r) => n + r.children!, 0)
        : ""
      : 0,
  );
  const [selected, setSelected] = useState<number[]>(
    existing?.assignments.map((r) => r.roomId) ?? [],
  );
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const attempt = useRef<{ payload: string; key: string } | null>(null);
  const rooms = useData(
    () =>
      access.data?.allowed && end > start && adults !== "" && adults > 0
        ? allPages<Room>(`/branches/${branchId}/rooms`, {
            category: "Platinum",
            checkIn: start,
            checkOut: end,
            adults,
            children: 0,
            guests: adults,
            multipleRooms: true,
          })
        : Promise.resolve([]),
    [branchId, access.data?.allowed, start, end, adults],
  );
  if (!access.data?.allowed) return null;
  const retained =
    existing?.assignments.map((r) => ({
      id: r.roomId,
      number: r.number,
      category: r.category,
      maxGuests: r.maxGuests,
      perNightRate: r.nightlyRate,
      currencyCode: existing.currencyCode,
    })) ?? [];
  const available = [
    ...retained,
    ...(rooms.data ?? []).filter(
      (r) => !retained.some((old) => old.id === r.id),
    ),
  ];
  return (
    <Card
      title={
        existing
          ? "Change Platinum accommodation"
          : "Reserve Platinum accommodation"
      }
    >
      <form
        className="ad-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (lock.current || children !== 0 || !adults) return;
          const chosen = available.filter((r) => selected.includes(r.id));
          if (
            !chosen.some((r) => r.category.toLowerCase() === "platinum") ||
            chosen.length !== selected.length ||
            chosen.length > adults ||
            chosen.reduce((n, r) => n + r.maxGuests, 0) < adults
          ) {
            setMessage(
              "Include a Platinum room and select enough capacity for the declared party.",
            );
            return;
          }
          lock.current = true;
          setBusy(true);
          setMessage("");
          const booking = {
            hotelId: branchId,
            checkIn: start,
            checkOut: end,
            guests: adults,
            adults,
            children: 0,
            rooms: selected.length,
            roomIds: selected,
            expectedTotal:
              (chosen.reduce(
                (n, r) => n + Math.round(r.perNightRate * 100),
                0,
              ) *
                nights(start, end)) /
              100,
          };
          const payload = JSON.stringify({
            customerEmail: email.trim(),
            booking,
          });
          if (attempt.current?.payload !== payload)
            attempt.current = { payload, key: crypto.randomUUID() };
          try {
            const path = `/branches/${branchId}/admin/platinum-reservations`;
            const result = existing
              ? await request<Booking>(
                  path + "/" + existing.id,
                  {
                    method: "PUT",
                    body: JSON.stringify({
                      checkIn: start,
                      checkOut: end,
                      guests: adults,
                      adults,
                      children,
                      roomIds: selected,
                      rooms: selected.length,
                      rowVersion: existing.rowVersion,
                    }),
                  },
                  true,
                )
              : await request<Booking>(
                  path,
                  {
                    method: "POST",
                    body: JSON.stringify({
                      customerEmail: email.trim(),
                      booking: { ...booking, requestId: attempt.current.key },
                    }),
                  },
                  true,
                );
            setMessage(
              (existing ? "Updated reservation #" : "Created reservation #") +
                result.id,
            );
            setSelected([]);
            attempt.current = null;
            rooms.retry();
            saved();
          } catch (error) {
            setMessage(
              error instanceof Error
                ? error.message
                : "Unable to confirm the reservation.",
            );
          } finally {
            lock.current = false;
            setBusy(false);
          }
        }}
      >
        <fieldset className="ad-stack" disabled={busy}>
          <legend>Adult-only stay for a registered customer</legend>
          <div className="ad-form-grid">
            <label className="ad-field">
              Registered customer email
              <input
                required
                readOnly={!!existing}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label className="ad-field">
              Arrival
              <input
                required
                type="date"
                min={today(zone)}
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
            </label>
            <label className="ad-field">
              Departure
              <input
                required
                type="date"
                min={(start && addDays(start, 1)) || undefined}
                value={end}
                onChange={(e) => setEnd(e.target.value)}
              />
            </label>
            <label className="ad-field">
              Adults (18 years and above)
              <input
                required
                type="number"
                min={1}
                max={10}
                value={adults}
                onChange={(e) =>
                  setAdults(e.target.value === "" ? "" : Number(e.target.value))
                }
              />
            </label>
            <label className="ad-field">
              Children (below 18, including infants)
              <input
                required
                type="number"
                min={0}
                max={10}
                value={children}
                onChange={(e) =>
                  setChildren(
                    e.target.value === "" ? "" : Number(e.target.value),
                  )
                }
              />
            </label>
          </div>
          <p>
            Platinum reservations are adult-only.{" "}
            {Number(children) > 0 &&
              "Choose Standard, Twin or VIP accommodation for a party with children."}
          </p>
          {rooms.loading ? (
            <p>Checking availability…</p>
          ) : rooms.error ? (
            <button type="button" onClick={rooms.retry}>
              Retry availability
            </button>
          ) : (
            !available.length && (
              <p>No Platinum rooms available for these dates.</p>
            )
          )}
          {available.map((r) => (
            <label className="ad-check" key={r.id}>
              <input
                type="checkbox"
                checked={selected.includes(r.id)}
                onChange={(e) =>
                  setSelected(
                    e.target.checked
                      ? [...selected, r.id]
                      : selected.filter((id) => id !== r.id),
                  )
                }
              />
              Room {r.number} · {r.maxGuests} guests ·{" "}
              {money(r.perNightRate, r.currencyCode)} per night
            </label>
          ))}
          {selected.some((id) => !available.some((r) => r.id === id)) && (
            <button type="button" onClick={() => setSelected([])}>
              Clear unavailable selection
            </button>
          )}
          <button
            className="ad-btn gold"
            disabled={rooms.loading || !selected.length || children !== 0}
          >
            {existing ? "Save Platinum changes" : "Create Platinum reservation"}
          </button>
        </fieldset>
        {message && <p role="status">{message}</p>}
        {existing && message && (
          <button type="button" onClick={saved}>
            Reload reservation details
          </button>
        )}
      </form>
    </Card>
  );
}
