import { existsSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  findActiveMembership: vi.fn(),
  currentAreaCoordinator: vi.fn(),
  isAreaCoordinator: vi.fn(),
  coordinatorMinistries: vi.fn(),
  eventFindUnique: vi.fn(),
  eventFindFirst: vi.fn(),
  moduleFindUnique: vi.fn(),
  moduleCreateMany: vi.fn(),
  moduleDeleteMany: vi.fn(),
  writeAuditLog: vi.fn(),
  tagFindFirst: vi.fn(),
  tagCreate: vi.fn(),
  tagUpdate: vi.fn(),
  tagFindMany: vi.fn(),
  attendeeFindFirst: vi.fn(),
  attendeeFindMany: vi.fn(),
  attendeeCount: vi.fn(),
  assignmentFindFirst: vi.fn(),
  assignmentFindMany: vi.fn(),
  assignmentCreate: vi.fn(),
  assignmentUpdate: vi.fn(),
  assignmentDelete: vi.fn(),
  assignmentFindUniqueOrThrow: vi.fn(),
  auditCreate: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/organizations/area-coordinators", () => ({
  currentAreaCoordinator: mocks.currentAreaCoordinator,
  isAreaCoordinator: mocks.isAreaCoordinator,
  coordinatorMinistriesForAccount: mocks.coordinatorMinistries,
}));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.findActiveMembership }));
vi.mock("@/lib/prisma", () => {
  const client = {
    event: { findUnique: mocks.eventFindUnique, findFirst: mocks.eventFindFirst },
    eventModule: { findUnique: mocks.moduleFindUnique, createMany: mocks.moduleCreateMany, deleteMany: mocks.moduleDeleteMany },
    eventTag: { findFirst: mocks.tagFindFirst, create: mocks.tagCreate, update: mocks.tagUpdate, findMany: mocks.tagFindMany },
    registrationAttendee: { findFirst: mocks.attendeeFindFirst, findMany: mocks.attendeeFindMany, count: mocks.attendeeCount },
    clubOrderNeed: { findUnique: async () => null },
    attendeeTagAssignment: { findFirst: mocks.assignmentFindFirst, findMany: mocks.assignmentFindMany, create: mocks.assignmentCreate, update: mocks.assignmentUpdate, delete: mocks.assignmentDelete, findUniqueOrThrow: mocks.assignmentFindUniqueOrThrow },
    auditLog: { create: mocks.auditCreate },
    $transaction: async (run: (tx: unknown) => unknown) => run(client),
  };
  return { getPrisma: () => client };
});

import type { MembershipLookup } from "@/modules/access/authorization";
import { Prisma } from "@prisma/client";
import { extractPersonPassToken } from "@/components/check-in-qr-decoding";
import { createAttendeePassToken } from "@/modules/checkin/attendee-pass-token";
import { applyAttendeeTag } from "@/modules/tags/repository";
import * as staffRoute from "@/app/api/events/[eventId]/recognitions/route";
import * as staffScan from "@/app/api/events/[eventId]/recognitions/scan/route";
import * as staffUpdate from "@/app/api/events/[eventId]/recognitions/[recognitionId]/route";
import * as staffMarks from "@/app/api/events/[eventId]/recognitions/marks/route";
import * as acRoute from "@/app/api/attendee/area-clubs/events/[eventId]/recognitions/route";
import * as acSettings from "@/app/api/attendee/area-clubs/events/[eventId]/recognitions/settings/route";
import * as acAttendees from "@/app/api/attendee/area-clubs/events/[eventId]/recognitions/attendees/route";
import * as acMarks from "@/app/api/attendee/area-clubs/events/[eventId]/recognitions/marks/route";
import * as acScan from "@/app/api/attendee/area-clubs/events/[eventId]/recognitions/scan/route";
import { updateRecognition } from "@/modules/recognitions/repository";

const lookup = (role: string | null) => (async () => (role ? { eventId: "event-1", userId: "u", role, status: "ACTIVE" as const, permissions: [] } : null)) as unknown as MembershipLookup;
const session = (globalRole: "SYSTEM_ADMIN" | null = null) => ({ user: { id: "u1", email: "u@example.org", displayName: "Staff Sample", globalRole } });
const ctx = { params: Promise.resolve({ eventId: "event-1" }) };
const ctxTag = { params: Promise.resolve({ eventId: "event-1", recognitionId: "tag-1" }) };
const as = (role: string | null) => mocks.findActiveMembership.mockImplementation(lookup(role));
const req = (method: string, body?: unknown) => new Request("https://events.imsda.test/api/x", { method, headers: { origin: "https://events.imsda.test", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const future = new Date(Date.now() + 86_400_000);
const passFor = (attendeeId: string, eventId = "event-1", expiresAt = future) => createAttendeePassToken({ eventId, attendeeId, expiresAt });
const coordinator = { id: "acct-1", displayName: "Coordinator Sample" };
const assignmentRow = (extra: Record<string, unknown> = {}) => ({
  id: "as-1",
  tag: { id: "tag-1", name: "Memory verses", color: "#1D4ED8", description: "", isActive: true },
  appliedBy: null,
  appliedByAccount: coordinator,
  appliedAt: new Date("2027-06-01T12:00:00Z"),
  removedBy: null,
  removedByAccount: null,
  removedAt: null,
  ...extra,
});
const attendeeRow = {
  id: "att-1",
  profileSnapshot: { firstName: "Alex", lastName: "Sample" },
  person: { firstName: "Alex", lastName: "Sample" },
  registration: { clubRegistration: { organizationId: "org1", teamKey: "", teamName: null, organization: { name: "Eagle Pathfinders" } } },
};

function asCoordinator(kinds: string[] = ["PATHFINDER"]) {
  mocks.currentAreaCoordinator.mockResolvedValue(coordinator);
  mocks.isAreaCoordinator.mockResolvedValue(true);
  mocks.coordinatorMinistries.mockResolvedValue(kinds);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentSession.mockResolvedValue(session());
  mocks.currentAreaCoordinator.mockResolvedValue(null);
  mocks.isAreaCoordinator.mockResolvedValue(false);
  mocks.coordinatorMinistries.mockResolvedValue([]);
  mocks.eventFindUnique.mockResolvedValue({ audience: "CLUB" });
  mocks.eventFindFirst.mockResolvedValue({ id: "event-1", name: "Sample Camporee" });
  mocks.moduleFindUnique.mockResolvedValue({ id: "m1" });
  mocks.tagFindFirst.mockResolvedValue({ id: "tag-1", name: "Memory verses", isActive: true, recognitionItem: "PIN" });
  mocks.tagFindMany.mockResolvedValue([]);
  mocks.tagCreate.mockResolvedValue({ id: "tag-9", name: "Memory verses", isActive: true });
  mocks.tagUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "tag-1", name: (data.name as string) ?? "Memory verses", isActive: (data.isActive as boolean) ?? true, recognitionItem: "PIN" }));
  mocks.attendeeFindFirst.mockResolvedValue({ id: "att-1" });
  mocks.attendeeFindMany.mockResolvedValue([]);
  mocks.attendeeCount.mockResolvedValue(0);
  mocks.assignmentFindFirst.mockResolvedValue(null);
  mocks.assignmentFindMany.mockResolvedValue([]);
  mocks.assignmentCreate.mockResolvedValue(assignmentRow());
  mocks.assignmentUpdate.mockResolvedValue(assignmentRow({ removedAt: new Date("2027-06-01T13:00:00Z"), removedByAccount: coordinator }));
  mocks.moduleCreateMany.mockResolvedValue({ count: 1 });
  mocks.moduleDeleteMany.mockResolvedValue({ count: 1 });
  mocks.auditCreate.mockResolvedValue({});
});

const acHandlers: Array<[string, () => Promise<Response>]> = [
  ["GET summary", () => acRoute.GET(req("GET"), ctx)],
  ["POST define", () => acRoute.POST(req("POST", { name: "Memory verses", item: "PIN" }), ctx)],
  ["PUT switch", () => acSettings.PUT(req("PUT", { enabled: true }), ctx)],
  ["GET attendees", () => acAttendees.GET(req("GET"), ctx)],
  ["POST mark", () => acMarks.POST(req("POST", { attendeeId: "att-1", recognitionId: "tag-1" }), ctx)],
  ["DELETE mark", () => acMarks.DELETE(req("DELETE", { attendeeId: "att-1", recognitionId: "tag-1" }), ctx)],
  ["POST scan", () => acScan.POST(req("POST", { pass: passFor("att-1") }), ctx)],
];

describe("Area Coordinator routes answer only a signed-in, active coordinator (#1683)", () => {
  it.each(acHandlers)("%s is not found for anyone who is not a coordinator (staff, a club director, signed out, staff acting as one), and writes nothing", async (_name, call) => {
    // `currentAreaCoordinator` answers null for all of them: no attendee account with a live grant and a passed second step.
    expect((await call()).status).toBe(404);
    for (const write of [mocks.assignmentCreate, mocks.assignmentUpdate, mocks.tagCreate, mocks.tagUpdate, mocks.moduleCreateMany, mocks.moduleDeleteMany, mocks.auditCreate, mocks.writeAuditLog]) expect(write).not.toHaveBeenCalled();
  });

  it.each(acHandlers)("%s is not found once the grant is revoked, even with a live session", async (_name, call) => {
    mocks.currentAreaCoordinator.mockResolvedValue(coordinator);
    mocks.isAreaCoordinator.mockResolvedValue(false);
    expect((await call()).status).toBe(404);
    expect(mocks.assignmentCreate).not.toHaveBeenCalled();
    expect(mocks.moduleCreateMany).not.toHaveBeenCalled();
    expect(mocks.tagCreate).not.toHaveBeenCalled();
  });

  it("is not found for an event that is unpublished, archived or not a club event, and writes nothing", async () => {
    asCoordinator();
    mocks.eventFindFirst.mockResolvedValue(null);
    for (const [, call] of acHandlers) expect((await call()).status).toBe(404);
    expect(mocks.eventFindFirst).toHaveBeenCalledWith({ where: { id: "event-1", archivedAt: null, audience: "CLUB", isPublished: true }, select: { id: true, name: true } });
    expect(mocks.assignmentCreate).not.toHaveBeenCalled();
    expect(mocks.moduleCreateMany).not.toHaveBeenCalled();
    expect(mocks.tagCreate).not.toHaveBeenCalled();
  });
});

describe("an Area Coordinator marks and undoes for their own clubs only (#1683)", () => {
  it("marks, recorded under their account and never a staff user, with an audit entry that names no person", async () => {
    asCoordinator();
    const response = await acMarks.POST(req("POST", { attendeeId: "att-1", recognitionId: "tag-1" }), ctx);
    expect(response.status).toBe(201);
    expect(mocks.assignmentCreate).toHaveBeenCalledWith(expect.objectContaining({ data: { eventId: "event-1", attendeeId: "att-1", tagId: "tag-1", appliedByAttendeeAccountId: "acct-1" } }));
    const audit = mocks.auditCreate.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(audit.data).toMatchObject({ action: "ATTENDEE_TAG_APPLIED", metadata: { attendeeId: "att-1", tagId: "tag-1", actorAttendeeAccountId: "acct-1", viaAreaCoordinator: true } });
    expect(audit.data).not.toHaveProperty("actorUserId");
  });

  it("looks the person up only among the clubs of the coordinator's ministries, so a club outside them is not found", async () => {
    asCoordinator(["ADVENTURER"]);
    mocks.attendeeFindFirst.mockResolvedValue(null);
    const response = await acMarks.POST(req("POST", { attendeeId: "att-pathfinder", recognitionId: "tag-1" }), ctx);
    expect(response.status).toBe(404);
    const where = mocks.attendeeFindFirst.mock.calls[0]![0].where;
    expect(where.registration.clubRegistration).toEqual({ is: { organization: expect.objectContaining({ clubKind: { in: ["ADVENTURER"] } }) } });
    expect(where.registration.status).toEqual({ in: ["SUBMITTED", "CONFIRMED"] });
    expect(mocks.assignmentCreate).not.toHaveBeenCalled();
  });

  it("a grant with no ministries matches no club", async () => {
    asCoordinator([]);
    await acMarks.POST(req("POST", { attendeeId: "att-1", recognitionId: "tag-1" }), ctx);
    expect(mocks.attendeeFindFirst.mock.calls[0]![0].where.registration.clubRegistration).toEqual({ is: { organization: expect.objectContaining({ clubKind: { in: [] } }) } });
  });

  it("undo is limited the same way, and stamps the removal with the account", async () => {
    asCoordinator();
    mocks.assignmentFindFirst.mockResolvedValue({ id: "as-1", appliedByAttendeeAccountId: "acct-1", tag: { name: "Memory verses", recognitionItem: "PIN" } });
    const response = await acMarks.DELETE(req("DELETE", { attendeeId: "att-1", recognitionId: "tag-1" }), ctx);
    expect(response.status).toBe(200);
    expect(mocks.assignmentUpdate).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "as-1" }, data: { removedAt: expect.any(Date), removedByAttendeeAccountId: "acct-1" } }));
    expect(mocks.assignmentDelete).not.toHaveBeenCalled();
    expect(mocks.auditCreate.mock.calls[0]![0].data).toMatchObject({ action: "ATTENDEE_TAG_REMOVED", metadata: { actorAttendeeAccountId: "acct-1", viaAreaCoordinator: true } });
    mocks.assignmentUpdate.mockClear();
    mocks.attendeeFindFirst.mockResolvedValue(null);
    expect((await acMarks.DELETE(req("DELETE", { attendeeId: "someone-else", recognitionId: "tag-1" }), ctx)).status).toBe(404);
    expect(mocks.assignmentUpdate).not.toHaveBeenCalled();
  });

  it("lets a coordinator undo only a mark they applied themselves, and answers a staff or other coordinator's mark with a neutral refusal", async () => {
    asCoordinator();
    for (const appliedByAttendeeAccountId of [null, "acct-other"]) {
      mocks.assignmentFindFirst.mockResolvedValue({ id: "as-1", appliedByAttendeeAccountId, tag: { name: "Memory verses", recognitionItem: "PIN" } });
      const response = await acMarks.DELETE(req("DELETE", { attendeeId: "att-1", recognitionId: "tag-1" }), ctx);
      expect(response.status).toBe(409);
      expect((await response.json()).message).toBe("This was marked by someone else, so it cannot be undone here. Ask the event director.");
    }
    expect(mocks.assignmentUpdate).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
    // Staff are unchanged: they undo any mark.
    as("EVENT_ADMIN");
    mocks.assignmentFindFirst.mockResolvedValue({ id: "as-1", appliedByAttendeeAccountId: "acct-other", tag: { name: "Memory verses", recognitionItem: "PIN" } });
    expect((await staffMarks.DELETE(req("DELETE", { attendeeId: "att-1", recognitionId: "tag-1" }), ctx)).status).toBe(200);
  });

  it("searches and totals only the coordinator's clubs", async () => {
    asCoordinator(["PATHFINDER", "ADVENTURER"]);
    await acAttendees.GET(req("GET"), ctx);
    expect(mocks.attendeeFindMany.mock.calls[0]![0].where.registration.clubRegistration).toEqual({ is: { organization: expect.objectContaining({ clubKind: { in: ["PATHFINDER", "ADVENTURER"] } }) } });
    mocks.tagFindMany.mockResolvedValue([{ id: "tag-1", name: "Memory verses", isActive: true, recognitionItem: "PIN" }]);
    await acRoute.GET(req("GET"), ctx);
    expect(mocks.assignmentFindMany.mock.calls.at(-1)![0].where.attendee.registration.clubRegistration.is.organization.clubKind).toEqual({ in: ["PATHFINDER", "ADVENTURER"] });
  });

  it("does nothing while the module is off, and refuses a mark for an unknown recognition", async () => {
    asCoordinator();
    mocks.moduleFindUnique.mockResolvedValue(null);
    const off = await acMarks.POST(req("POST", { attendeeId: "att-1", recognitionId: "tag-1" }), ctx);
    expect(off.status).toBe(409);
    expect((await off.json()).error).toBe("MODULE_OFF");
    mocks.moduleFindUnique.mockResolvedValue({ id: "m1" });
    mocks.tagFindFirst.mockResolvedValue(null);
    expect((await acMarks.POST(req("POST", { attendeeId: "att-1", recognitionId: "ordinary-tag" }), ctx)).status).toBe(404);
    expect(mocks.assignmentCreate).not.toHaveBeenCalled();
  });

  it("gives a coordinator no way to change anything but this tool: marking cannot reach the staff attendee tag path for ordinary tags", async () => {
    asCoordinator();
    // The marks route resolves a recognition tag only (recognitionItem not null); an ordinary tag id is "not found".
    mocks.tagFindFirst.mockResolvedValue(null);
    await acMarks.POST(req("POST", { attendeeId: "att-1", recognitionId: "ordinary-tag" }), ctx);
    expect(mocks.tagFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ recognitionItem: { not: null } }) }));
  });
});

describe("the Area Coordinator switch (#1683)", () => {
  it("switches on, audited under the account, and an off-by-default event has no module row until then", async () => {
    asCoordinator();
    const response = await acSettings.PUT(req("PUT", { enabled: true }), ctx);
    expect(response.status).toBe(200);
    expect(mocks.moduleCreateMany).toHaveBeenCalledWith({ data: [{ eventId: "event-1", moduleKey: "recognitions" }], skipDuplicates: true });
    const entry = mocks.writeAuditLog.mock.calls[0]![0] as Record<string, unknown>;
    expect(entry).toMatchObject({ action: "EVENT_MODULE_ENABLED", metadata: { actorAttendeeAccountId: "acct-1", viaAreaCoordinator: true } });
    expect(entry).not.toHaveProperty("actorUserId");
  });

  it("switching off removes only the module row and keeps every recognition and mark", async () => {
    asCoordinator();
    const response = await acSettings.PUT(req("PUT", { enabled: false }), ctx);
    expect(response.status).toBe(200);
    expect(mocks.moduleDeleteMany).toHaveBeenCalledWith({ where: { eventId: "event-1", moduleKey: "recognitions" } });
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "EVENT_MODULE_DISABLED" }), expect.anything());
    for (const touched of [mocks.assignmentUpdate, mocks.assignmentDelete, mocks.assignmentCreate, mocks.tagUpdate, mocks.tagCreate]) expect(touched).not.toHaveBeenCalled();
  });

  it("a repeat changes and audits nothing, and a bad body is refused", async () => {
    asCoordinator();
    mocks.moduleCreateMany.mockResolvedValue({ count: 0 });
    expect((await acSettings.PUT(req("PUT", { enabled: true }), ctx)).status).toBe(200);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    expect((await acSettings.PUT(req("PUT", { enabled: "yes" }), ctx)).status).toBe(400);
  });

  it("is off by default and applies only to club events", async () => {
    const { defaultModuleKeys, creationModuleKeys, eventModuleDefinition, scopedToggleModuleKeys } = await import("@/modules/event-modules/catalog");
    expect(eventModuleDefinition("recognitions")).toMatchObject({ offByDefault: true, alwaysOn: false, appliesTo: "club-audience", routes: ["/more/recognitions", "/account/area-clubs/events"] });
    expect(defaultModuleKeys("CLUB")).not.toContain("recognitions");
    expect(creationModuleKeys("CLUB")).not.toContain("recognitions");
    expect(scopedToggleModuleKeys).toContain("recognitions");
  });
});

describe("listing, renaming and switching off a recognition (#1683)", () => {
  it("lets a coordinator list one, audited under their account", async () => {
    asCoordinator();
    const response = await acRoute.POST(req("POST", { name: "Memory verses", item: "PIN" }), ctx);
    expect(response.status).toBe(201);
    const audit = mocks.auditCreate.mock.calls[0]![0].data as Record<string, unknown>;
    expect(audit).toMatchObject({ action: "TAG_CREATED", metadata: { recognitionItem: "PIN", actorAttendeeAccountId: "acct-1", viaAreaCoordinator: true } });
    expect(audit).not.toHaveProperty("actorUserId");
  });

  it("renames, keeping the marks and writing an audit entry with the old and new names", async () => {
    as("EVENT_ADMIN");
    const response = await staffUpdate.PATCH(req("PATCH", { name: "Memory verse pins" }), ctxTag);
    expect(response.status).toBe(200);
    expect((await response.json()).recognition).toMatchObject({ id: "tag-1", name: "Memory verse pins", item: "PIN" });
    expect(mocks.tagUpdate).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "tag-1" }, data: { name: "Memory verse pins", normalizedName: "memory verse pins" } }));
    expect(mocks.auditCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "TAG_UPDATED", actorUserId: "u1", metadata: expect.objectContaining({ nameChanged: true, previousName: "Memory verses", newName: "Memory verse pins" }) }) });
    for (const touched of [mocks.assignmentUpdate, mocks.assignmentDelete, mocks.assignmentCreate]) expect(touched).not.toHaveBeenCalled();
  });

  it("switches off without touching a single mark, and back on", async () => {
    as("EVENT_ADMIN");
    expect((await staffUpdate.PATCH(req("PATCH", { isActive: false }), ctxTag)).status).toBe(200);
    expect(mocks.tagUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { isActive: false } }));
    expect(mocks.auditCreate.mock.calls[0]![0].data).toMatchObject({ summary: "Switched recognition Memory verses off.", metadata: expect.objectContaining({ activeChanged: true, isActive: false }) });
    mocks.tagFindFirst.mockResolvedValue({ id: "tag-1", name: "Memory verses", isActive: false, recognitionItem: "PIN" });
    expect((await staffUpdate.PATCH(req("PATCH", { isActive: true }), ctxTag)).status).toBe(200);
    expect(mocks.tagUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ data: { isActive: true } }));
    for (const touched of [mocks.assignmentUpdate, mocks.assignmentDelete, mocks.assignmentCreate, mocks.assignmentFindMany]) expect(touched).not.toHaveBeenCalled();
  });

  it("a change that changes nothing writes nothing", async () => {
    as("EVENT_ADMIN");
    expect((await staffUpdate.PATCH(req("PATCH", { name: "Memory verses", isActive: true }), ctxTag)).status).toBe(200);
    expect(mocks.tagUpdate).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("answers a name already taken with 409, an unknown or ordinary tag with 404, and a bad body with 400", async () => {
    as("EVENT_ADMIN");
    mocks.tagUpdate.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" }));
    const taken = await staffUpdate.PATCH(req("PATCH", { name: "Taken name" }), ctxTag);
    expect(taken.status).toBe(409);
    expect((await taken.json()).error).toBe("NAME_CONFLICT");
    mocks.tagFindFirst.mockResolvedValue(null);
    expect((await staffUpdate.PATCH(req("PATCH", { name: "Other name" }), ctxTag)).status).toBe(404);
    expect(mocks.tagFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ recognitionItem: { not: null } }) }));
    for (const body of [{}, { name: "x" }, { name: "Fine name", item: "PATCH" }, { isActive: "no" }]) expect((await staffUpdate.PATCH(req("PATCH", body), ctxTag)).status).toBe(400);
  });

  it("answers a coordinator's name clash with the same neutral message, whatever it clashed with", async () => {
    asCoordinator();
    mocks.tagCreate.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" }));
    const taken = await acRoute.POST(req("POST", { name: "Taken name", item: "PIN" }), ctx);
    expect(taken.status).toBe(409);
    const body = await taken.json();
    expect(body.message).toBe("Choose a different name.");
    expect(body.message).not.toMatch(/tag/i);
    as("EVENT_ADMIN");
    mocks.tagUpdate.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" }));
    const staff = await staffUpdate.PATCH(req("PATCH", { name: "Taken name" }), ctxTag);
    expect((await staff.json()).message).toBe("A recognition or tag with that name already exists for this event.");
  });

  it("gives a coordinator no way to rename or switch off a recognition: there is no coordinator route, and the repository refuses a coordinator actor", async () => {
    asCoordinator();
    expect(existsSync("app/api/attendee/area-clubs/events/[eventId]/recognitions/[recognitionId]/route.ts")).toBe(false);
    for (const body of [{ name: "Verses" }, { isActive: false }]) {
      await expect(updateRecognition("event-1", "tag-1", { kind: "area-coordinator", accountId: "acct-1", clubKinds: ["PATHFINDER"] }, body)).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    expect(mocks.tagUpdate).not.toHaveBeenCalled();
    expect(mocks.auditCreate).not.toHaveBeenCalled();
  });

  it("counts a switched-off recognition nowhere in the order counts, while its marks stay stored", async () => {
    as("REGISTRATION_MANAGER");
    mocks.tagFindMany.mockResolvedValue([
      { id: "tag-1", name: "Memory verses", isActive: true, recognitionItem: "PIN" },
      { id: "tag-2", name: "Read the Bible through", isActive: false, recognitionItem: "PATCH" },
    ]);
    // The totals query asks only for marks of active recognitions; the stored marks for the off one are never read or removed.
    mocks.assignmentFindMany.mockResolvedValue([{ tagId: "tag-1", attendee: attendeeRow }]);
    const body = await (await staffRoute.GET(req("GET"), ctx)).json();
    expect(mocks.assignmentFindMany.mock.calls[0]![0].where.tag).toEqual({ recognitionItem: { not: null }, isActive: true });
    expect(body.summary.perItem).toEqual({ PIN: 1, PATCH: 0, STAR: 0 });
    expect(body.summary.perRecognition.map((row: { id: string }) => row.id)).toEqual(["tag-1"]);
    expect(body.definitions).toHaveLength(2);
    expect(mocks.assignmentUpdate).not.toHaveBeenCalled();
  });
});

describe("staff roles for the new routes (#1683)", () => {
  it("scan needs the registration permission, rename needs event setup; check-in staff, read-only staff, someone with no role and a signed-out visitor get neither", async () => {
    for (const role of ["CHECK_IN_STAFF", "READ_ONLY_STAFF", "FINANCE_MANAGER", null]) {
      as(role);
      expect((await staffScan.POST(req("POST", { pass: passFor("att-1") }), ctx)).status).toBe(403);
      expect((await staffUpdate.PATCH(req("PATCH", { isActive: false }), ctxTag)).status).toBe(403);
    }
    as("REGISTRATION_MANAGER");
    expect((await staffUpdate.PATCH(req("PATCH", { isActive: false }), ctxTag)).status).toBe(403);
    mocks.attendeeFindFirst.mockResolvedValue(attendeeRow);
    expect((await staffScan.POST(req("POST", { pass: passFor("att-1") }), ctx)).status).toBe(200);
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    expect((await staffScan.POST(req("POST", { pass: passFor("att-1") }), ctx)).status).toBe(401);
    expect((await staffUpdate.PATCH(req("PATCH", { isActive: false }), ctxTag)).status).toBe(401);
    expect(mocks.tagUpdate).not.toHaveBeenCalled();
  });

  it("a system administrator, an Event Admin and the Clubs Administrator (an Event Admin on club events) can scan, mark and rename", async () => {
    mocks.attendeeFindFirst.mockResolvedValue(attendeeRow);
    for (const [globalRole, role] of [["SYSTEM_ADMIN", null], [null, "EVENT_ADMIN"]] as const) {
      mocks.getCurrentSession.mockResolvedValue(session(globalRole));
      as(role);
      expect((await staffScan.POST(req("POST", { pass: passFor("att-1") }), ctx)).status).toBe(200);
      expect((await staffMarks.POST(req("POST", { attendeeId: "att-1", recognitionId: "tag-1" }), ctx)).status).toBe(201);
      expect((await staffUpdate.PATCH(req("PATCH", { name: "Verses" }), ctxTag)).status).toBe(200);
    }
  });

  it("a staff mark is still recorded under the staff user", async () => {
    as("REGISTRATION_MANAGER");
    await staffMarks.POST(req("POST", { attendeeId: "att-1", recognitionId: "tag-1" }), ctx);
    expect(mocks.assignmentCreate).toHaveBeenCalledWith(expect.objectContaining({ data: { eventId: "event-1", attendeeId: "att-1", tagId: "tag-1", appliedByUserId: "u1" } }));
    expect(mocks.auditCreate.mock.calls[0]![0].data).toMatchObject({ actorUserId: "u1" });
  });

  it("the event setup routes of a staff member answer nothing for a coordinator's session alone", async () => {
    // A coordinator holds no staff role on the event, so the staff routes refuse them.
    asCoordinator();
    as(null);
    expect((await staffMarks.POST(req("POST", { attendeeId: "att-1", recognitionId: "tag-1" }), ctx)).status).toBe(403);
    expect((await staffRoute.POST(req("POST", { name: "Memory verses", item: "PIN" }), ctx)).status).toBe(403);
    expect(mocks.assignmentCreate).not.toHaveBeenCalled();
  });
});

describe("marking by QR scan (#1683)", () => {
  it("opens a person from the same signed attendee pass the check-in desk scans, with their name, club and what they earned, and marks nothing", async () => {
    as("REGISTRATION_MANAGER");
    mocks.attendeeFindFirst.mockResolvedValue({ ...attendeeRow, profileSnapshot: { firstName: "Alex", lastName: "Sample", medical: "never shown" } });
    mocks.assignmentFindMany.mockResolvedValue([{ attendeeId: "att-1", tagId: "tag-1" }]);
    const response = await staffScan.POST(req("POST", { pass: passFor("att-1") }), ctx);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ person: { attendeeId: "att-1", name: "Alex Sample", clubName: "Eagle Pathfinders", earnedRecognitionIds: ["tag-1"] } });
    expect(JSON.stringify(body)).not.toContain("never shown");
    expect(mocks.attendeeFindFirst.mock.calls[0]![0].where).toMatchObject({ id: "att-1", eventId: "event-1", registration: { status: { in: ["SUBMITTED", "CONFIRMED"] }, clubRegistration: { isNot: null } } });
    expect(mocks.assignmentCreate).not.toHaveBeenCalled();
  });

  it("scans, marks and undoes in turn", async () => {
    as("REGISTRATION_MANAGER");
    mocks.attendeeFindFirst.mockResolvedValue(attendeeRow);
    const person = (await (await staffScan.POST(req("POST", { pass: passFor("att-1") }), ctx)).json()).person as { attendeeId: string };
    expect((await staffMarks.POST(req("POST", { attendeeId: person.attendeeId, recognitionId: "tag-1" }), ctx)).status).toBe(201);
    mocks.assignmentFindFirst.mockResolvedValue({ id: "as-1", tag: { name: "Memory verses", recognitionItem: "PIN" } });
    mocks.assignmentUpdate.mockResolvedValue(assignmentRow({ appliedBy: { id: "u1", displayName: "Staff Sample" }, removedBy: { id: "u1", displayName: "Staff Sample" }, removedAt: new Date("2027-06-01T13:00:00Z") }));
    expect((await staffMarks.DELETE(req("DELETE", { attendeeId: person.attendeeId, recognitionId: "tag-1" }), ctx)).status).toBe(200);
    expect(mocks.auditCreate.mock.calls.map((call) => (call[0] as { data: { action: string } }).data.action)).toEqual(["ATTENDEE_TAG_APPLIED", "ATTENDEE_TAG_REMOVED"]);
  });

  it("answers one plain 'not valid' for a pass from another event, a club pass, an expired pass, a forged or garbled pass, and a missing person", async () => {
    as("REGISTRATION_MANAGER");
    const bad = [
      passFor("att-1", "event-2"),
      "imsda-club-pass.v1.eyJ4IjoxfQ.sig",
      passFor("att-1", "event-1", new Date(Date.now() - 1000)),
      `${passFor("att-1").slice(0, -4)}AAAA`,
      "not a pass",
    ];
    for (const pass of bad) {
      const response = await staffScan.POST(req("POST", { pass }), ctx);
      expect(response.status).toBe(404);
      expect((await response.json()).error).toBe("PASS_UNAVAILABLE");
    }
    expect(mocks.attendeeFindFirst).not.toHaveBeenCalled();
    mocks.attendeeFindFirst.mockResolvedValue(null);
    const missing = await staffScan.POST(req("POST", { pass: passFor("gone") }), ctx);
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toBe("PASS_UNAVAILABLE");
    expect((await staffScan.POST(req("POST", {}), ctx)).status).toBe(400);
  });

  it("is refused while the module is off", async () => {
    as("REGISTRATION_MANAGER");
    mocks.moduleFindUnique.mockResolvedValue(null);
    expect((await staffScan.POST(req("POST", { pass: passFor("att-1") }), ctx)).status).toBe(409);
    expect(mocks.attendeeFindFirst).not.toHaveBeenCalled();
  });

  it("limits a coordinator's scan to their own clubs, and answers a person outside them like a missing one", async () => {
    asCoordinator(["ADVENTURER"]);
    mocks.attendeeFindFirst.mockResolvedValue(null);
    const response = await acScan.POST(req("POST", { pass: passFor("att-pathfinder") }), ctx);
    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe("PASS_UNAVAILABLE");
    expect(mocks.attendeeFindFirst.mock.calls[0]![0].where.registration.clubRegistration).toEqual({ is: { organization: expect.objectContaining({ clubKind: { in: ["ADVENTURER"] } }) } });
    mocks.attendeeFindFirst.mockResolvedValue(attendeeRow);
    expect((await acScan.POST(req("POST", { pass: passFor("att-1") }), ctx)).status).toBe(200);
  });

  it("reads the pass out of a scanned QR the way the check-in scanner does, but takes only a person's pass", () => {
    const token = passFor("att-1");
    expect(extractPersonPassToken(token)).toBe(token);
    expect(extractPersonPassToken(`https://events.imsda.test/check-in?pass=${encodeURIComponent(token)}`)).toBe(token);
    expect(extractPersonPassToken("imsda-club-pass.v1.abc.def")).toBeNull();
    expect(extractPersonPassToken("https://example.org/?pass=other")).toBeNull();
    expect(extractPersonPassToken("hello")).toBeNull();
  });
});

describe("who marked it is kept for a coordinator's mark (#1683)", () => {
  it("shows the coordinator on the assignment history, and a staff user as before", async () => {
    const mark = await applyAttendeeTag("event-1", "att-1", "tag-1", { attendeeAccountId: "acct-1" }, { allowRecognition: true });
    expect(mark.appliedBy).toEqual({ id: "acct-1", displayName: "Coordinator Sample (Area Coordinator)" });
    mocks.assignmentCreate.mockResolvedValue(assignmentRow({ appliedBy: { id: "u1", displayName: "Staff Sample" }, appliedByAccount: null }));
    const staffMark = await applyAttendeeTag("event-1", "att-1", "tag-1", "u1", { allowRecognition: true });
    expect(staffMark.appliedBy).toEqual({ id: "u1", displayName: "Staff Sample" });
  });
});

describe("the follow-ups migration (#1683)", () => {
  const sql = readFileSync("prisma/migrations/20270201400000_event_recognitions_followups/migration.sql", "utf8").replace(/^--.*$/gm, "");
  const schema = readFileSync("prisma/schema.prisma", "utf8");

  it("only adds columns and a check, relaxes one column, and moves, deletes and drops nothing", () => {
    expect(sql).not.toMatch(/\bDROP\s+(TABLE|COLUMN|INDEX|CONSTRAINT)\b/i);
    expect(sql).not.toMatch(/^\s*(INSERT|UPDATE|DELETE)\b/im);
    expect(sql).not.toContain('"EventModule"');
    expect(sql).toContain('ALTER COLUMN "appliedByUserId" DROP NOT NULL');
    expect(sql).toContain('ADD COLUMN "appliedByAttendeeAccountId" TEXT;');
    expect(sql).toContain('ADD COLUMN "removedByAttendeeAccountId" TEXT;');
  });

  it("keeps every mark naming who made it, and the applied-by account link restricts deletion so the check cannot be broken", () => {
    expect(sql).toContain('CHECK ("appliedByUserId" IS NOT NULL OR "appliedByAttendeeAccountId" IS NOT NULL)');
    expect(sql).toMatch(/appliedByAttendeeAccountId_fkey[^;]+ON DELETE RESTRICT/);
    expect(sql).toMatch(/removedByAttendeeAccountId_fkey[^;]+ON DELETE SET NULL/);
  });

  it("matches the schema", () => {
    const model = schema.slice(schema.indexOf("model AttendeeTagAssignment {"), schema.indexOf("model StaffNote {"));
    expect(model).toContain("appliedByUserId String?");
    expect(model).toContain("appliedByAttendeeAccountId String?");
    expect(model).toContain("removedByAttendeeAccountId String?");
    expect(model).toMatch(/appliedByAccount[^\n]+onDelete: Restrict/);
    expect(model).toMatch(/removedByAccount[^\n]+onDelete: SetNull/);
  });
});
