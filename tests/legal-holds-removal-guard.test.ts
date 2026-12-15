import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { attendeesUnderRetentionHold, lockRetentionHoldsForRemoval, RETENTION_HOLD_REMOVAL_MESSAGE } from "@/modules/legal-holds/removal-guard";
import { RegistrationAmendmentError } from "@/modules/registrations/amendments-repository";
import { clubRegistrationApiError, directorAmendmentMessage } from "@/modules/club-registrations/api-errors";
import { groupAmendmentMessage, groupRegistrationApiError } from "@/modules/group-registrations/api-errors";

/** The shared removal guard: a hold on the person or the event refuses removal. Synthetic ids only. */

function makeTx(holds: Array<{ scope: "PERSON" | "EVENT"; personId: string | null; eventId: string | null }>) {
  return { $executeRaw: vi.fn(async () => 0), healthSnapshotHold: { findMany: vi.fn(async () => holds) } };
}
const people = [{ id: "a-1", personId: "p-1" }, { id: "a-2", personId: "p-2" }, { id: "a-3", personId: null }];

describe("attendeesUnderRetentionHold", () => {
  it("returns only the people a person hold covers", async () => {
    const tx = makeTx([{ scope: "PERSON", personId: "p-2", eventId: null }]);
    expect(await attendeesUnderRetentionHold(tx as never, { eventId: "e-1", attendees: people })).toEqual([people[1]]);
  });

  it("returns everyone when the event is held", async () => {
    const tx = makeTx([{ scope: "EVENT", personId: null, eventId: "e-1" }]);
    expect(await attendeesUnderRetentionHold(tx as never, { eventId: "e-1", attendees: people })).toHaveLength(3);
  });

  it("ignores a hold on another event, and a lifted hold is never loaded", async () => {
    const tx = makeTx([{ scope: "EVENT", personId: null, eventId: "e-2" }]);
    expect(await attendeesUnderRetentionHold(tx as never, { eventId: "e-1", attendees: people })).toEqual([]);
    expect(tx.healthSnapshotHold.findMany).toHaveBeenCalledWith({ where: { liftedAt: null }, select: { scope: true, personId: true, eventId: true } });
  });

  it("reads nothing for an empty list, and never locks by itself", async () => {
    const tx = makeTx([]);
    expect(await attendeesUnderRetentionHold(tx as never, { eventId: "e-1", attendees: [] })).toEqual([]);
    expect(tx.healthSnapshotHold.findMany).not.toHaveBeenCalled();
    await attendeesUnderRetentionHold(tx as never, { eventId: "e-1", attendees: people });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("takes the share lock on the hold table when asked", async () => {
    const tx = makeTx([]);
    await lockRetentionHoldsForRemoval(tx as never);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });
});

describe("what each audience reads", () => {
  const error = new RegistrationAmendmentError("ATTENDEE_UNDER_HOLD", RETENTION_HOLD_REMOVAL_MESSAGE, [], { attendeeName: "Riley Sample" });

  it("keeps the system administrator wording for staff only", () => {
    expect(error.message).toContain("Ask a system administrator to lift the hold first.");
    expect(groupAmendmentMessage(error)).not.toMatch(/hold|Administrator/i);
    expect(directorAmendmentMessage(error)).not.toMatch(/hold|Administrator/i);
    expect(directorAmendmentMessage(error)).toContain("Riley Sample");
  });

  it("sends directors and group contacts a neutral error code, never the hold one", async () => {
    const club = clubRegistrationApiError(error, "amend");
    const group = groupRegistrationApiError(error, "amend");
    for (const response of [club, group]) {
      const body = await response!.json();
      expect(body.error).toBe("ATTENDEE_CANNOT_BE_REMOVED");
      expect(JSON.stringify(body)).not.toMatch(/hold|Administrator/i);
    }
  });
});
