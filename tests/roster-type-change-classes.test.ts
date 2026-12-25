import { beforeEach, describe, expect, it, vi } from "vitest";

/** A roster type change that starts or stops class seat use, while classes are held. Synthetic data only. */
vi.mock("server-only", () => ({}));

import { upcomingEventWithClassPlaces } from "@/modules/honors/seat-type-change";

const now = new Date("2026-10-15T15:00:00.000Z");
const attendee = (endsAt: string) => ({
  id: "attendee-1", registrationId: "registration-1",
  registration: { event: { name: "Honors Weekend", timezone: "America/Chicago", endsAt: new Date(endsAt) }, location: null },
});

function client(options: { endsAt?: string; picks?: boolean; place?: boolean }) {
  return {
    registrationAttendee: { findMany: vi.fn().mockResolvedValue([attendee(options.endsAt ?? "2026-12-06T20:00:00.000Z")]) },
    honorEnrollment: { findFirst: vi.fn().mockResolvedValue(options.picks ? { registrationAttendeeId: "attendee-1" } : null) },
    honorClassWaitlistEntry: { findFirst: vi.fn().mockResolvedValue(options.place ? { registrationAttendeeId: "attendee-1" } : null) },
    $executeRaw: vi.fn().mockResolvedValue(1),
  };
}

let tx: ReturnType<typeof client>;
const check = () => upcomingEventWithClassPlaces(tx as never, "club-1", "member-1", now);
beforeEach(() => { tx = client({}); });

describe("classes held by a roster member", () => {
  it("finds a pick or a waitlist place on an event still to come", async () => {
    tx = client({ picks: true });
    await expect(check()).resolves.toBe("Honors Weekend");
    tx = client({ place: true });
    await expect(check()).resolves.toBe("Honors Weekend");
    expect(tx.$executeRaw).toHaveBeenCalled();
  });

  it("looks only at the club's own registrations, on events that are not archived", async () => {
    await check();
    expect(tx.registrationAttendee.findMany.mock.calls[0]![0].where.registration).toEqual({
      status: { in: ["SUBMITTED", "CONFIRMED"] }, clubRegistration: { organizationId: "club-1" }, event: { archivedAt: null },
    });
  });

  it("finds nothing when none is held, or the event has ended", async () => {
    await expect(check()).resolves.toBeNull();
    tx = client({ picks: true, endsAt: "2026-09-01T20:00:00.000Z" });
    await expect(check()).resolves.toBeNull();
    expect(tx.honorEnrollment.findFirst).not.toHaveBeenCalled();
  });
});
