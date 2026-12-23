/* eslint-disable @typescript-eslint/no-explicit-any -- the fake database receives loosely typed Prisma arguments */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #1517: an event can be for Pathfinder clubs, Adventurer clubs or both. The other kind is not offered it and cannot start
 * a new registration; a club that already registered keeps its access; a guest club's own event is always open to it.
 * Synthetic data only.
 */

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  getPrisma: vi.fn(),
  writeAuditLog: vi.fn(),
  requirePermission: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/access/authorization", async (actual) => ({ ...(await actual<object>()), requirePermission: mocks.requirePermission }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => ({ user: { id: "staff-1" } }) }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));

import { PUT } from "@/app/api/events/[eventId]/club-kinds/route";
import { AccessDeniedError } from "@/modules/access/authorization";
import { clubMayStartRegistration, clubMayUseEvent } from "@/modules/club-registrations/event-gate";
import { listClubEvents, requireClubEventForClub, saveClubRegistrationDraft } from "@/modules/club-registrations/repository";
import { rosterRolePrefill, unmatchedRosterRole, withClubMemberLabels } from "@/modules/club-registrations/domain";
import { clubMemberWording, eventOffersClubKind } from "@/modules/organizations/club-kind";

const clubs: Record<string, { guestEventId: string | null; clubKind: string }> = {
  pathfinder: { guestEventId: null, clubKind: "PATHFINDER" },
  adventurer: { guestEventId: null, clubKind: "ADVENTURER" },
  registered: { guestEventId: null, clubKind: "ADVENTURER" },
  guest: { guestEventId: "event-1", clubKind: "ADVENTURER" },
};

let clubKinds: string[];
let listWhere: any;
const update = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  clubKinds = ["PATHFINDER"];
  listWhere = null;
  const client = {
    organization: { findUnique: vi.fn(async ({ where }: any) => clubs[where.id] ?? null) },
    event: {
      findFirst: vi.fn(async ({ where, select }: any) => ({
        id: where.id,
        clubKinds,
        ...(select?.clubRegistrations ? { clubRegistrations: select.clubRegistrations.where.organizationId === "registered" ? [{ id: "reg" }] : [] } : {}),
      })),
      findMany: vi.fn(async ({ where }: any) => { listWhere = where; return []; }),
      findUnique: vi.fn(async () => ({ audience: "CLUB", name: "Synthetic Fair", clubKinds })),
      update,
    },
    $transaction: async (run: (tx: unknown) => unknown) => run(client),
  };
  mocks.getPrisma.mockReturnValue(client);
});

describe("which clubs an event is offered to", () => {
  it("offers both kinds by default, and only the chosen kind otherwise", () => {
    for (const kinds of [undefined, [], ["PATHFINDER", "ADVENTURER"]]) {
      expect(eventOffersClubKind(kinds, "ADVENTURER")).toBe(true);
      expect(eventOffersClubKind(kinds, "PATHFINDER")).toBe(true);
    }
    expect(eventOffersClubKind(["PATHFINDER"], "ADVENTURER")).toBe(false);
    // A club with no kind recorded reads as Pathfinder.
    expect(eventOffersClubKind(["PATHFINDER"], null)).toBe(true);
    expect(eventOffersClubKind(["ADVENTURER"], null)).toBe(false);
  });

  it("refuses the other kind, keeps a registered club's access, and lets a guest club use its own event", async () => {
    expect(await clubMayUseEvent("pathfinder", "event-1")).toBe(true);
    expect(await clubMayUseEvent("adventurer", "event-1")).toBe(false);
    expect(await clubMayUseEvent("registered", "event-1")).toBe(true);
    expect(await clubMayUseEvent("guest", "event-1")).toBe(true);
    expect(await clubMayStartRegistration("adventurer", "event-1")).toBe(false);
    // Keeping an existing registration never means starting another (a second team).
    expect(await clubMayStartRegistration("registered", "event-1")).toBe(false);
    expect(await clubMayStartRegistration("guest", "event-1")).toBe(true);
    await expect(requireClubEventForClub("adventurer", "event-1")).rejects.toMatchObject({ code: "EVENT_NOT_FOUND" });
  });

  it("refuses a draft save from the other kind, including from a club that keeps an existing registration", async () => {
    const input = { selectedMemberIds: [], guests: [], responses: {}, attendeeResponses: {}, baseRevision: 0, saveId: "save-00000001" };
    for (const club of ["adventurer", "registered"]) {
      await expect(saveClubRegistrationDraft(club, "event-1", { accountId: "a" }, input as never)).rejects.toMatchObject({ code: "EVENT_NOT_FOUND" });
    }
  });

  it("lists, for each club, events offered to its kind or already registered", async () => {
    await listClubEvents("adventurer");
    expect(listWhere.OR).toEqual([{ clubKinds: { has: "ADVENTURER" } }, { clubRegistrations: { some: { organizationId: "adventurer" } } }]);
    await listClubEvents("guest");
    expect(listWhere.OR).toBeUndefined();
    expect(listWhere.id).toBe("event-1");
  });
});

describe("the staff setting", () => {
  const call = (body: unknown) => PUT(
    new Request("https://events.imsda.test/api/events/event-1/club-kinds", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ eventId: "event-1" }) },
  );

  it("saves and audits a change for an event administrator", async () => {
    mocks.requirePermission.mockResolvedValue({ user: { id: "staff-1" } });
    clubKinds = ["PATHFINDER", "ADVENTURER"];
    const response = await call({ clubKinds: ["ADVENTURER"] });
    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "event-1", "CONFIGURE_EVENT", expect.anything());
    expect(update).toHaveBeenCalledWith({ where: { id: "event-1" }, data: { clubKinds: ["ADVENTURER"] } });
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "EVENT_CLUB_KINDS_UPDATED", metadata: { before: ["PATHFINDER", "ADVENTURER"], after: ["ADVENTURER"] } }), expect.anything());
  });

  it("refuses no kind at all, and anyone without the permission", async () => {
    mocks.requirePermission.mockResolvedValue({ user: { id: "staff-1" } });
    expect((await call({ clubKinds: [] })).status).toBe(400);
    mocks.requirePermission.mockRejectedValue(new AccessDeniedError("No.", 403, "PERMISSION_DENIED"));
    expect((await call({ clubKinds: ["ADVENTURER"] })).status).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });
});

describe("member wording", () => {
  it("leaves Pathfinder text exactly as written", () => {
    const text = "Not a Pathfinder is only for ages 10 to 17.";
    expect(clubMemberWording(text, "PATHFINDER")).toBe(text);
    expect(clubMemberWording(text, undefined)).toBe(text);
    expect(clubMemberWording(text, "ADVENTURER")).toBe("Not an Adventurer is only for ages 10 to 17.");
  });

  it("relabels only the role choice for an Adventurer club, keeping the stored value", () => {
    const definition = { sections: [{ fields: [{ key: "attendee_type", options: ["Pathfinder", "Adult"] }, { key: "other", options: ["Pathfinder"] }] }] } as never;
    expect(withClubMemberLabels(definition, "PATHFINDER")).toBe(definition);
    const relabelled = withClubMemberLabels(definition, "ADVENTURER") as any;
    expect(relabelled.sections[0].fields[0]).toEqual({ key: "attendee_type", options: ["Pathfinder", "Adult"], optionLabels: { Pathfinder: "Adventurer" } });
    expect(relabelled.sections[0].fields[1]).toEqual({ key: "other", options: ["Pathfinder"] });
    const both = { sections: [{ fields: [{ key: "attendee_type", options: ["Pathfinder", " adventurer "] }] }] } as never;
    expect(withClubMemberLabels(both, "ADVENTURER")).toEqual(both);
  });
});

describe("an Adventurer club's roster role", () => {
  const definition = { sections: [{ fields: [{ key: "attendee_type", scope: "ATTENDEE", type: "SELECT", options: ["Pathfinder", "Adult"] }] }] } as never;
  const person = { firstName: "Test", lastName: "Child", ageOnEventDate: 7, gender: null, attendeeType: "YOUTH" as const, role: "Adventurer" };

  it("answers the form's Pathfinder choice, so a young child is not left unmatched", () => {
    expect(rosterRolePrefill(definition, person)).toEqual({ attendee_type: "Pathfinder" });
    expect(unmatchedRosterRole(definition, person)).toBeNull();
  });
});
