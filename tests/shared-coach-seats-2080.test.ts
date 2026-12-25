import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  getTeamSettings: vi.fn(),
  writeAuditLog: vi.fn(),
  appendLedgerEntry: vi.fn(),
  staffLedgerActor: vi.fn(),
}));
vi.mock("@/modules/club-teams/settings-repository", () => ({ getTeamSettings: mocks.getTeamSettings }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/ledger/entries", () => ({ appendLedgerEntry: mocks.appendLedgerEntry, staffLedgerActor: mocks.staffLedgerActor }));

import { decideSharedCoachSeats, sharedCoachSeatChanges, type SharedCoachRow } from "@/modules/club-teams/shared-coach-seats-domain";
import { coachesCountedElsewhere, reconcileSharedCoachSeats } from "@/modules/club-teams/shared-coach-seats";
import { calculateRosterTotal, registrationFormDefinitionSchema } from "@/modules/forms/definition";
import { preparePublicRegistration } from "@/modules/forms/public-domain";
import { attendeesWhoCheckIn, projectCheckInArrivals } from "@/modules/checkin/arrival-view";

// Synthetic people and teams only (#2080).

const row = (rowId: string, personId: string, registrationId: string, submittedAt: string, extra: Partial<SharedCoachRow> = {}): SharedCoachRow => ({
  rowId, personId, registrationId, submittedAt: new Date(submittedAt), coach: true, countsForEvent: true, ...extra,
});

describe("decideSharedCoachSeats (#2080)", () => {
  it("counts a coach on the earliest-submitted team when no row counts yet", () => {
    const decided = decideSharedCoachSeats([
      row("later", "coach-1", "reg-2", "2026-11-02T10:00:00Z", { countsForEvent: false }),
      row("first", "coach-1", "reg-1", "2026-11-01T10:00:00Z", { countsForEvent: false }),
    ]);
    expect(decided.get("first")).toBe(true);
    expect(decided.get("later")).toBe(false);
  });

  it("keeps the one counted row where it is, even on a later team", () => {
    const rows = [
      row("first", "coach-1", "reg-1", "2026-11-01T10:00:00Z", { countsForEvent: false }),
      row("later", "coach-1", "reg-2", "2026-11-02T10:00:00Z", { countsForEvent: true }),
    ];
    expect(sharedCoachSeatChanges(rows)).toEqual([]);
  });

  it("keeps only the earliest of several counted rows", () => {
    const changes = sharedCoachSeatChanges([
      row("b", "coach-1", "reg-2", "2026-11-02T10:00:00Z"),
      row("a", "coach-1", "reg-1", "2026-11-01T10:00:00Z"),
      row("c", "coach-1", "reg-3", "2026-11-03T10:00:00Z"),
    ]);
    expect(changes.map((change) => [change.row.rowId, change.countsForEvent])).toEqual([["b", false], ["c", false]]);
  });

  it("always counts a row that is not a coach's, and each coach separately", () => {
    const decided = decideSharedCoachSeats([
      row("member", "kid-1", "reg-1", "2026-11-01T10:00:00Z", { coach: false, countsForEvent: false }),
      row("x1", "coach-1", "reg-1", "2026-11-01T10:00:00Z"),
      row("y1", "coach-2", "reg-2", "2026-11-02T10:00:00Z"),
      row("y2", "coach-2", "reg-1", "2026-11-01T10:00:00Z", { countsForEvent: false }),
    ]);
    expect(Object.fromEntries(decided)).toEqual({ member: true, x1: true, y1: true, y2: false });
  });

  it("keeps a seat a seated team holds when an earlier team comes back (promoted or reinstated)", () => {
    // The first team was cancelled, so the second took the seat; reinstating the first leaves it there.
    const decided = decideSharedCoachSeats([
      row("reinstated", "coach-1", "reg-1", "2026-11-01T10:00:00Z", { countsForEvent: true, incoming: true }),
      row("held", "coach-1", "reg-2", "2026-11-02T10:00:00Z", { countsForEvent: true }),
    ]);
    expect(decided.get("reinstated")).toBe(false);
    expect(decided.get("held")).toBe(true);
  });

  it("gives a just-added row way to the coach's counted row, wherever it is", () => {
    const changes = sharedCoachSeatChanges([
      row("added-to-first", "coach-1", "reg-1", "2026-11-01T10:00:00Z", { countsForEvent: true, incoming: true }),
      row("held", "coach-1", "reg-2", "2026-11-02T10:00:00Z", { countsForEvent: true }),
    ]);
    expect(changes.map((change) => [change.row.rowId, change.countsForEvent])).toEqual([["added-to-first", false]]);
  });

  it("counts the earliest row, incoming or not, when no seated row counts", () => {
    const decided = decideSharedCoachSeats([
      row("promoted", "coach-1", "reg-1", "2026-11-01T10:00:00Z", { countsForEvent: false, incoming: true }),
      row("later", "coach-1", "reg-2", "2026-11-02T10:00:00Z", { countsForEvent: false }),
    ]);
    expect(decided.get("promoted")).toBe(true);
    expect(decided.get("later")).toBe(false);
  });

  it("breaks a tie in submission time by registration id, so the choice is stable", () => {
    const decided = decideSharedCoachSeats([
      row("on-b", "coach-1", "reg-b", "2026-11-01T10:00:00Z", { countsForEvent: false }),
      row("on-a", "coach-1", "reg-a", "2026-11-01T10:00:00Z", { countsForEvent: false }),
    ]);
    expect(decided.get("on-a")).toBe(true);
    expect(decided.get("on-b")).toBe(false);
  });
});

const definition = registrationFormDefinitionSchema.parse({
  title: "Synthetic team form",
  description: "",
  confirmationMessage: "Done",
  attendeeRoster: { enabled: true, minAttendees: 1, maxAttendees: 10, attendeeLabel: "Attendee", addButtonLabel: "Add another attendee" },
  sections: [{
    id: "s_main",
    title: "Main",
    description: "",
    fields: [
      { id: "f_first", key: "first_name", label: "First name", helpText: "", type: "TEXT", scope: "ATTENDEE", required: true, options: [] },
      { id: "f_last", key: "last_name", label: "Last name", helpText: "", type: "TEXT", scope: "ATTENDEE", required: true, options: [] },
      { id: "f_role", key: "attendee_type", label: "Role", helpText: "", type: "RADIO", scope: "ATTENDEE", required: true, options: ["Pathfinder", "Coach"], choicePricesCents: { Pathfinder: 1000, Coach: 1500 } },
      { id: "f_sponsor", key: "meal_sponsorship_count", label: "People sponsored", helpText: "", type: "NUMBER", scope: "REGISTRATION", required: false, options: [], creditCentsPerUnit: -100, capUnitsAtAttendeeCount: true },
    ],
  }],
});
const people = [
  { first_name: "Avery", last_name: "Example", attendee_type: "Pathfinder" },
  { first_name: "Blair", last_name: "Example", attendee_type: "Pathfinder" },
  { first_name: "Casey", last_name: "Sample", attendee_type: "Coach" },
];

describe("pricing a roster with unpriced people (#2080)", () => {
  it("leaves an unpriced person out of the attendee lines and the attendee count, keeping the others' positions", () => {
    const all = calculateRosterTotal(definition, { meal_sponsorship_count: 5 }, people, "2026-11-01");
    const withoutCoach = calculateRosterTotal(definition, { meal_sponsorship_count: 5 }, people, "2026-11-01", new Set([2]));
    // Three people: $35, less a sponsorship capped at three people. Without the coach: $20, capped at two.
    expect(all.totalCents).toBe(3500 - 300);
    expect(withoutCoach.totalCents).toBe(2000 - 200);
    expect(withoutCoach.lineItems.filter((line) => line.attendeeIndex !== undefined).map((line) => line.attendeeIndex)).toEqual([0, 1]);
  });

  it("prices the same as before when no one is left out", () => {
    expect(calculateRosterTotal(definition, {}, people, "2026-11-01", new Set()).totalCents).toBe(calculateRosterTotal(definition, {}, people, "2026-11-01").totalCents);
  });

  it("passes the unpriced people through preparePublicRegistration, and changes nothing else", () => {
    const input = {
      versionId: "version-1",
      idempotencyKey: "synthetic-key-1",
      responses: {},
      attendees: people.map((responses, index) => ({ clientId: `c${index}`, responses })),
      website: "" as const,
    };
    const plain = preparePublicRegistration(definition, input, { timeZone: "America/Chicago", now: new Date("2026-11-01T18:00:00Z") });
    const unpriced = preparePublicRegistration(definition, input, { timeZone: "America/Chicago", now: new Date("2026-11-01T18:00:00Z"), unpricedAttendeeIndexes: new Set([2]) });
    expect(plain.calculation.totalCents).toBe(3500);
    expect(unpriced.calculation.totalCents).toBe(2000);
    expect(unpriced.attendees).toHaveLength(3);
    expect(unpriced.issues).toEqual(plain.issues);
  });
});

type Attendee = { id: string; personId: string; teamRole: "COACH" | "MEMBER"; responses: Record<string, unknown>; countsForEvent: boolean; firstName?: string };
type Team = { id: string; submittedAt: string; totalCents: number; paidCents?: number; attendees: Attendee[] };

function teamRow(team: Team) {
  return {
    id: team.id,
    confirmationCode: `CODE-${team.id}`,
    totalAmount: team.totalCents / 100,
    submittedAt: new Date(team.submittedAt),
    createdAt: new Date(team.submittedAt),
    payments: team.paidCents ? [{ amount: team.paidCents / 100, refunds: [] }] : [],
    operations: [],
    publicFormSubmission: { responses: {}, pricingSnapshot: { pricingDate: "2026-11-01" }, createdAt: new Date(team.submittedAt), formVersion: { definition } },
    attendees: team.attendees.map((attendee) => ({
      id: attendee.id,
      personId: attendee.personId,
      profileSnapshot: { firstName: attendee.firstName ?? "Sam", lastName: "Synthetic", teamRole: attendee.teamRole },
      formResponses: attendee.responses,
      countsForEvent: attendee.countsForEvent,
    })),
  };
}

function reconcileTx(teams: Team[], seatEntries: Array<{ attendeeId: string; chargeLeftInPlace: boolean }> = [], holderStatus = "CONFIRMED") {
  const rows = teams.flatMap((team) => team.attendees.map((attendee) => ({ id: attendee.id, personId: attendee.personId, registrationId: team.id })));
  return {
    registration: { findMany: vi.fn().mockResolvedValue(teams.map(teamRow)), update: vi.fn() },
    // The rows include a cancelled team's: its seat entry still counts.
    registrationAttendee: { update: vi.fn(), findMany: vi.fn().mockResolvedValue([...rows, { id: "c-cancelled", personId: "person-coach", registrationId: "reg-cancelled" }]) },
    memberTransferRegistrationMove: { findMany: vi.fn().mockResolvedValue([{ transfer: { personId: "person-coach" }, fromRegistration: { status: holderStatus } }]) },
    auditLog: { findMany: vi.fn().mockResolvedValue(seatEntries.length > 0 ? [{ metadata: { attendees: seatEntries } }] : []) },
  };
}

const kid = (id: string): Attendee => ({ id, personId: `person-${id}`, teamRole: "MEMBER", responses: { attendee_type: "Pathfinder" }, countsForEvent: true });
const coachOn = (id: string, countsForEvent: boolean): Attendee => ({ id, personId: "person-coach", teamRole: "COACH", responses: { attendee_type: "Coach" }, countsForEvent, firstName: "Casey" });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getTeamSettings.mockResolvedValue({ allowMultipleTeams: true });
  mocks.writeAuditLog.mockResolvedValue({ id: "audit-1" });
  mocks.staffLedgerActor.mockResolvedValue({ type: "STAFF", id: "user-1", name: "Staff" });
});

describe("reconcileSharedCoachSeats (#2080)", () => {
  it("does nothing on an event that does not let a club register several teams", async () => {
    mocks.getTeamSettings.mockResolvedValue({ allowMultipleTeams: false });
    const tx = reconcileTx([]);
    expect(await reconcileSharedCoachSeats(tx as never, { eventId: "event-1", organizationId: "club-1" })).toEqual({ changes: [], repriced: [] });
    expect(tx.registration.findMany).not.toHaveBeenCalled();
  });

  it("counts and charges the coach on the later team once the first team is gone (cancelled, or the coach removed from it)", async () => {
    // Only the later team is left active: its coach row was uncounted and uncharged ($20 for two team members).
    const tx = reconcileTx([{ id: "reg-2", submittedAt: "2026-11-02T10:00:00Z", totalCents: 2000, attendees: [kid("k3"), kid("k4"), coachOn("c2", false)] }]);
    const result = await reconcileSharedCoachSeats(tx as never, { eventId: "event-1", organizationId: "club-1", actorUserId: "user-1" });
    expect(tx.registrationAttendee.update).toHaveBeenCalledWith({ where: { id: "c2" }, data: { countsForEvent: true } });
    expect(tx.registration.update).toHaveBeenCalledWith({ where: { id: "reg-2" }, data: { totalAmount: 35 } });
    expect(result.repriced).toEqual([{ registrationId: "reg-2", previousTotalCents: 2000, totalCents: 3500 }]);
    expect(mocks.appendLedgerEntry).toHaveBeenCalledWith(tx, expect.objectContaining({
      registrationId: "reg-2", kind: "CHARGE", amountCents: 1500, sourceType: "SHARED_COACH_SEAT", sourceId: "audit-1", origin: "LIVE",
    }));
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "CLUB_TEAM_SHARED_COACH_SEAT", entityId: "reg-2", actorUserId: "user-1" }), tx);
  });

  it("uncounts and uncharges a coach just added to a later team, by exactly their price", async () => {
    const tx = reconcileTx([
      { id: "reg-1", submittedAt: "2026-11-01T10:00:00Z", totalCents: 3500, attendees: [kid("k1"), kid("k2"), coachOn("c1", true)] },
      { id: "reg-2", submittedAt: "2026-11-02T10:00:00Z", totalCents: 3500, attendees: [kid("k3"), kid("k4"), coachOn("c2", true)] },
    ]);
    const result = await reconcileSharedCoachSeats(tx as never, { eventId: "event-1", organizationId: "club-1", actorAccountId: "account-1" });
    expect(result.changes).toEqual([{ registrationId: "reg-2", attendeeId: "c2", personId: "person-coach", countsForEvent: false }]);
    expect(tx.registration.update).toHaveBeenCalledTimes(1);
    expect(tx.registration.update).toHaveBeenCalledWith({ where: { id: "reg-2" }, data: { totalAmount: 20 } });
    expect(mocks.appendLedgerEntry).toHaveBeenCalledWith(tx, expect.objectContaining({ kind: "CREDIT", amountCents: -1500, actor: { type: "ATTENDEE_ACCOUNT", id: "account-1", name: null } }));
  });

  it("refuses to lower a team's total below what it has paid, so the save that caused it rolls back", async () => {
    const tx = reconcileTx([
      { id: "reg-1", submittedAt: "2026-11-01T10:00:00Z", totalCents: 3500, attendees: [kid("k1"), kid("k2"), coachOn("c1", true)] },
      { id: "reg-2", submittedAt: "2026-11-02T10:00:00Z", totalCents: 3500, paidCents: 3500, attendees: [kid("k3"), kid("k4"), coachOn("c2", true)] },
    ]);
    await expect(reconcileSharedCoachSeats(tx as never, { eventId: "event-1", organizationId: "club-1" })).rejects.toMatchObject({ code: "SHARED_COACH_PAID" });
    expect(mocks.appendLedgerEntry).not.toHaveBeenCalled();
  });

  it("uncounts and credits a promoted earlier team's coach, leaving the seated team's charge where it is", async () => {
    const tx = reconcileTx([
      { id: "reg-1", submittedAt: "2026-11-01T10:00:00Z", totalCents: 3500, attendees: [kid("k1"), kid("k2"), coachOn("c1", true)] },
      { id: "reg-2", submittedAt: "2026-11-02T10:00:00Z", totalCents: 3500, attendees: [kid("k3"), kid("k4"), coachOn("c2", true)] },
    ]);
    const result = await reconcileSharedCoachSeats(tx as never, { eventId: "event-1", organizationId: "club-1", incoming: { registrationIds: ["reg-1"] } });
    expect(result.changes).toEqual([{ registrationId: "reg-1", attendeeId: "c1", personId: "person-coach", countsForEvent: false }]);
    expect(tx.registration.update).toHaveBeenCalledTimes(1);
    expect(tx.registration.update).toHaveBeenCalledWith({ where: { id: "reg-1" }, data: { totalAmount: 20 } });
  });

  it("leaves a coach added to the earlier team uncounted when a later team holds their seat", async () => {
    const tx = reconcileTx([
      { id: "reg-1", submittedAt: "2026-11-01T10:00:00Z", totalCents: 2000, attendees: [kid("k1"), kid("k2"), coachOn("c1", false)] },
      { id: "reg-2", submittedAt: "2026-11-02T10:00:00Z", totalCents: 3500, attendees: [kid("k3"), kid("k4"), coachOn("c2", true)] },
    ]);
    expect(await reconcileSharedCoachSeats(tx as never, { eventId: "event-1", organizationId: "club-1", incoming: { attendeeIds: ["c1"] } })).toEqual({ changes: [], repriced: [] });
  });

  it("gives a substituted-in coach's row way to the seat they hold elsewhere, and charges their old seat's next team", async () => {
    // Row c1 on reg-1 held another coach's seat; that coach is replaced by person-coach, who already counts on reg-2.
    const tx = reconcileTx([
      { id: "reg-1", submittedAt: "2026-11-01T10:00:00Z", totalCents: 3500, attendees: [kid("k1"), kid("k2"), coachOn("c1", true)] },
      { id: "reg-2", submittedAt: "2026-11-02T10:00:00Z", totalCents: 3500, attendees: [kid("k3"), kid("k4"), coachOn("c2", true)] },
    ]);
    const result = await reconcileSharedCoachSeats(tx as never, { eventId: "event-1", organizationId: "club-1", incoming: { attendeeIds: ["c1"] } });
    expect(result.changes).toEqual([{ registrationId: "reg-1", attendeeId: "c1", personId: "person-coach", countsForEvent: false }]);
    expect(result.repriced).toEqual([{ registrationId: "reg-1", previousTotalCents: 3500, totalCents: 2000 }]);
  });

  it("moves a transferred coach's seat without adding or removing a charge anywhere", async () => {
    // The moved row (counted on the old club's first team) left; the old club's second team now seats the coach, at no charge.
    const tx = reconcileTx([{ id: "reg-2", submittedAt: "2026-11-02T10:00:00Z", totalCents: 2000, attendees: [kid("k3"), kid("k4"), coachOn("c2", false)] }]);
    const result = await reconcileSharedCoachSeats(tx as never, { eventId: "event-1", organizationId: "club-1", incoming: { attendeeIds: ["c1"] }, unrepricedPersonIds: ["person-coach"] });
    expect(tx.registrationAttendee.update).toHaveBeenCalledWith({ where: { id: "c2" }, data: { countsForEvent: true } });
    expect(result.repriced).toEqual([]);
    expect(tx.registration.update).not.toHaveBeenCalled();
    expect(mocks.appendLedgerEntry).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ chargeLeftInPlace: true }) }), tx);
  });

  it("adds no charge when a seat that arrived without one moves again", async () => {
    const tx = reconcileTx(
      [{ id: "reg-3", submittedAt: "2026-11-03T10:00:00Z", totalCents: 2000, attendees: [kid("k5"), kid("k6"), coachOn("c3", false)] }],
      [{ attendeeId: "c-cancelled", chargeLeftInPlace: true }],
    );
    const result = await reconcileSharedCoachSeats(tx as never, { eventId: "event-1", organizationId: "club-1" });
    expect(tx.registrationAttendee.update).toHaveBeenCalledWith({ where: { id: "c3" }, data: { countsForEvent: true } });
    expect(result.repriced).toEqual([]);
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ chargeLeftInPlace: true }) }), tx);
  });

  it("charges the next team once the registration holding the charge is cancelled", async () => {
    const tx = reconcileTx(
      [{ id: "reg-3", submittedAt: "2026-11-03T10:00:00Z", totalCents: 2000, attendees: [kid("k5"), kid("k6"), coachOn("c3", false)] }],
      [{ attendeeId: "c-cancelled", chargeLeftInPlace: true }],
      "CANCELLED",
    );
    const result = await reconcileSharedCoachSeats(tx as never, { eventId: "event-1", organizationId: "club-1" });
    expect(result.repriced).toEqual([{ registrationId: "reg-3", previousTotalCents: 2000, totalCents: 3500 }]);
    // The total is repriced, and the seat stays marked for reconciliation.
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ chargeLeftInPlace: true, attendees: [expect.objectContaining({ storedTotalRepriced: true })] }) }), tx);
  });

  it("prices on the answers being saved, not the last stored ones", async () => {
    // Five people sponsored at $1 each, capped at the people counted: taking the coach out also takes $1 of sponsorship off.
    const tx = reconcileTx([
      { id: "reg-1", submittedAt: "2026-11-01T10:00:00Z", totalCents: 3500, attendees: [kid("k1"), kid("k2"), coachOn("c1", true)] },
      { id: "reg-2", submittedAt: "2026-11-02T10:00:00Z", totalCents: 3200, attendees: [kid("k3"), kid("k4"), coachOn("c2", true)] },
    ]);
    const result = await reconcileSharedCoachSeats(tx as never, {
      eventId: "event-1", organizationId: "club-1", incoming: { attendeeIds: ["c2"] },
      registrationAnswers: { registrationId: "reg-2", responses: { meal_sponsorship_count: 5 }, pricingDate: "2026-11-01" },
    });
    expect(result.repriced).toEqual([{ registrationId: "reg-2", previousTotalCents: 3200, totalCents: 1800 }]);
  });

  it("checks every team against what it paid before writing anything", async () => {
    // A second coach is charged on reg-1 first in order, but reg-2's refusal stops the whole settlement before any write.
    const otherCoach = (id: string, countsForEvent: boolean): Attendee => ({ ...coachOn(id, countsForEvent), personId: "person-coach-2" });
    const tx = reconcileTx([
      { id: "reg-1", submittedAt: "2026-11-01T10:00:00Z", totalCents: 3500, attendees: [kid("k1"), coachOn("c1", true), otherCoach("d1", false)] },
      { id: "reg-2", submittedAt: "2026-11-02T10:00:00Z", totalCents: 3500, paidCents: 3500, attendees: [kid("k3"), kid("k4"), coachOn("c2", true)] },
    ]);
    await expect(reconcileSharedCoachSeats(tx as never, { eventId: "event-1", organizationId: "club-1", incoming: { registrationIds: ["reg-2"] } })).rejects.toMatchObject({ code: "SHARED_COACH_PAID" });
    expect(tx.registrationAttendee.update).not.toHaveBeenCalled();
    expect(tx.registration.update).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("names the team registration whose attendee-type answer needs correcting", async () => {
    const typed = registrationFormDefinitionSchema.parse({
      ...definition,
      sections: [{
        ...definition.sections[0]!,
        fields: definition.sections[0]!.fields.map((field) => field.key === "attendee_type"
          ? { ...field, optionSource: "ATTENDEE_TYPES", choicePricesCents: undefined }
          : field).concat({ id: "f_fee", key: "fee", label: "Fee", helpText: "", type: "CALCULATED", scope: "ATTENDEE", required: false, options: [], priceCents: 1000, attendeeTypePricesCents: { COACH: 1500 } }),
      }],
    });
    const stored = { ...kid("k1"), responses: { attendee_type: ["Pathfinder"] } };
    const teams = [{ id: "reg-2", submittedAt: "2026-11-02T10:00:00Z", totalCents: 1000, attendees: [stored, coachOn("c2", false)] }];
    const tx = reconcileTx(teams);
    const found = teamRow(teams[0]!);
    found.publicFormSubmission.formVersion.definition = typed;
    tx.registration.findMany.mockResolvedValue([found]);

    await expect(reconcileSharedCoachSeats(tx as never, { eventId: "event-1", organizationId: "club-1" }))
      .rejects.toMatchObject({ name: "ClubTeamError", code: "SHARED_COACH_ANSWER", message: expect.stringContaining("CODE-reg-2") });
    expect(tx.registration.update).not.toHaveBeenCalled();
  });

  it("changes nothing when every coach already counts once", async () => {
    const tx = reconcileTx([
      { id: "reg-1", submittedAt: "2026-11-01T10:00:00Z", totalCents: 3500, attendees: [kid("k1"), kid("k2"), coachOn("c1", true)] },
      { id: "reg-2", submittedAt: "2026-11-02T10:00:00Z", totalCents: 2000, attendees: [kid("k3"), kid("k4"), coachOn("c2", false)] },
    ]);
    expect(await reconcileSharedCoachSeats(tx as never, { eventId: "event-1", organizationId: "club-1" })).toEqual({ changes: [], repriced: [] });
    expect(tx.registrationAttendee.update).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});

describe("coachesCountedElsewhere (#2080)", () => {
  it("returns only people with a counted coach row on another active team of the club", async () => {
    const findMany = vi.fn().mockResolvedValue([
      { personId: "person-coach", profileSnapshot: { teamRole: "COACH" } },
      { personId: "person-member", profileSnapshot: { teamRole: "MEMBER" } },
    ]);
    const found = await coachesCountedElsewhere({ registrationAttendee: { findMany } } as never, {
      eventId: "event-1", organizationId: "club-1", personIds: ["person-coach", "person-member"], excludeRegistrationId: "reg-9",
    });
    expect([...found]).toEqual(["person-coach"]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        countsForEvent: true,
        registrationId: { not: "reg-9" },
        registration: { status: { in: ["SUBMITTED", "CONFIRMED"] }, clubRegistration: { is: { organizationId: "club-1" } } },
      }),
    }));
  });

  it("reads nothing for no people", async () => {
    const findMany = vi.fn();
    expect((await coachesCountedElsewhere({ registrationAttendee: { findMany } } as never, { eventId: "e", organizationId: "c", personIds: [] })).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe("check-in lists a shared coach once (#2080)", () => {
  const arrival = (id: string, countsForEvent: boolean) => ({ id, firstName: "Casey", lastName: id, attendeeType: "Adult", checkedIn: false, checkedInAt: null, countsForEvent });
  const registrations = [
    { confirmationCode: "ONE", balanceCents: 0, attendees: [arrival("first-team", true)] },
    { confirmationCode: "TWO", balanceCents: 0, attendees: [arrival("member", true), arrival("later-team", false)] },
  ];

  it("leaves the uncounted row out of the arrivals and the party size", () => {
    const arrivals = projectCheckInArrivals(registrations, { showBalances: false });
    expect(arrivals.map((entry) => entry.id)).toEqual(["first-team", "member"]);
    expect(arrivals.find((entry) => entry.id === "member")?.partySize).toBe(1);
  });

  it("leaves the uncounted row off badges, passes and labels", () => {
    expect(attendeesWhoCheckIn(registrations).flatMap((registration) => registration.attendees.map((attendee) => attendee.id))).toEqual(["first-team", "member"]);
  });
});
