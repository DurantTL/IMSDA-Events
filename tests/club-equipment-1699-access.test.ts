import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who can manage club equipment (#1699): director, deputy, registrar, reporter, another club's director, an Area Coordinator
 * and staff (with and without an act-as), through the real club access check, on the page and every route. Only sign-in,
 * directory, feature and repository lookups are mocked. Synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  currentStaffActingContext: vi.fn(),
  getCurrentAttendee: vi.fn(),
  listDirectedClubs: vi.fn(),
  accountNeedsSecondStep: vi.fn(),
  passkeysConfigured: vi.fn(),
  prisma: {
    attendeeMfaEnrollment: { findUnique: vi.fn() },
    attendeePasskey: { count: vi.fn() },
    attendeeSession: { findUnique: vi.fn() },
    organization: { findUnique: vi.fn() },
  },
  isClubFeatureEnabled: vi.fn(),
  createClubEquipmentItem: vi.fn(),
  updateClubEquipmentItem: vi.fn(),
  deleteClubEquipmentItem: vi.fn(),
  lendClubEquipment: vi.fn(),
  returnClubEquipment: vi.fn(),
  loadClubEquipment: vi.fn(),
  rejectCrossOriginRequest: vi.fn(),
  rateLimit: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`); }),
  notFound: vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, notFound: mocks.notFound, useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: mocks.accountNeedsSecondStep }));
vi.mock("@/modules/attendee-accounts/passkeys", () => ({ passkeysConfigured: mocks.passkeysConfigured }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ twoStepRedirectPath: vi.fn(async () => "/account/two-step") }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubEquipmentRateLimit: mocks.rateLimit }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: mocks.isClubFeatureEnabled }));
vi.mock("@/modules/club-equipment/repository", async () => {
  const actual = await vi.importActual<typeof import("@/modules/club-equipment/repository")>("@/modules/club-equipment/repository");
  return {
    ...actual,
    createClubEquipmentItem: mocks.createClubEquipmentItem,
    updateClubEquipmentItem: mocks.updateClubEquipmentItem,
    deleteClubEquipmentItem: mocks.deleteClubEquipmentItem,
    lendClubEquipment: mocks.lendClubEquipment,
    returnClubEquipment: mocks.returnClubEquipment,
    loadClubEquipment: mocks.loadClubEquipment,
  };
});

import ClubEquipmentPage, { metadata } from "@/app/(public)/account/(portal)/clubs/[organizationId]/equipment/page";
import { POST } from "@/app/api/attendee/clubs/[organizationId]/equipment/route";
import { DELETE, PATCH } from "@/app/api/attendee/clubs/[organizationId]/equipment/[itemId]/route";
import { POST as LEND } from "@/app/api/attendee/clubs/[organizationId]/equipment/[itemId]/loans/route";
import { POST as RETURN } from "@/app/api/attendee/clubs/[organizationId]/equipment/loans/[loanId]/return/route";
import { ClubEquipment } from "@/components/club-equipment";

type Role = "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
const params = { params: Promise.resolve({ organizationId: "club-1" }) };
const itemParams = { params: Promise.resolve({ organizationId: "club-1", itemId: "item-1" }) };
const loanParams = { params: Promise.resolve({ organizationId: "club-1", loanId: "loan-1" }) };
const url = "https://events.imsda.test/api/attendee/clubs/club-1/equipment";
const json = (method: string, path: string, body?: unknown) => new Request(`${url}${path}`, {
  method,
  headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const list = {
  today: "2026-11-12",
  items: [{
    id: "item-1", name: "Six-person tent", quantity: 4, condition: "GOOD", location: "Church basement shelf", notes: null, out: 1, available: 3,
    openLoans: [{ id: "loan-1", borrowerName: "Ann Example", quantity: 1, dueDate: "2026-11-05", overdueDays: 7 }],
  }],
  overdue: [{ loanId: "loan-1", itemId: "item-1", itemName: "Six-person tent", borrowerName: "Ann Example", quantity: 1, dueDate: "2026-11-05", overdueDays: 7 }],
  people: [{ id: "m1", name: "Ann Example", typeLabel: "Youth" }, { id: "m2", name: "Dana Sample", typeLabel: "Adult" }],
};

function signedInAs(role: Role | null, clubId = "club-1") {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "account-1" }, via: "attendee", sessionId: "session-1" });
  mocks.listDirectedClubs.mockResolvedValue(role ? [{ organizationId: clubId, name: "Test Pathfinders", role, sponsoringChurch: null }] : []);
  mocks.accountNeedsSecondStep.mockResolvedValue("OK");
  mocks.prisma.attendeeMfaEnrollment.findUnique.mockResolvedValue({ status: "ACTIVE" });
  mocks.prisma.attendeePasskey.count.mockResolvedValue(0);
  mocks.prisma.attendeeSession.findUnique.mockResolvedValue({ secondFactorVerifiedAt: new Date() });
}

function actingAsDirector(organizationId = "club-1", extra: Record<string, unknown> = {}) {
  mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId, userId: "staff-1", staffSessionId: "s", actAsId: "act-1", ...extra });
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true, name: "Test Pathfinders", parentOrganization: null });
}

function staffNotActing() {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-12T12:00:00.000Z"));
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.passkeysConfigured.mockResolvedValue(false);
  mocks.isClubFeatureEnabled.mockResolvedValue(true);
  mocks.createClubEquipmentItem.mockResolvedValue({ id: "item-1" });
  mocks.updateClubEquipmentItem.mockResolvedValue(undefined);
  mocks.deleteClubEquipmentItem.mockResolvedValue(undefined);
  mocks.lendClubEquipment.mockResolvedValue({ id: "loan-1" });
  mocks.returnClubEquipment.mockResolvedValue(undefined);
  mocks.loadClubEquipment.mockImplementation(async (_id: string, capabilities: { editProfile: boolean }) => (capabilities.editProfile ? list : null));
});

const item = { name: "Six-person tent", quantity: 4, condition: "GOOD" };

/** Every write route, as [name, call, the mock that must stay untouched when refused]. */
const writes = [
  ["add", () => POST(json("POST", "", item), params), () => mocks.createClubEquipmentItem],
  ["change", () => PATCH(json("PATCH", "/item-1", { quantity: 5 }), itemParams), () => mocks.updateClubEquipmentItem],
  ["delete", () => DELETE(json("DELETE", "/item-1"), itemParams), () => mocks.deleteClubEquipmentItem],
  ["lend", () => LEND(json("POST", "/item-1/loans", { borrowerMemberId: "m1", quantity: 1, dueDate: "2026-11-20" }), itemParams), () => mocks.lendClubEquipment],
  ["return", () => RETURN(json("POST", "/loans/loan-1/return", { condition: "FAIR" }), loanParams), () => mocks.returnClubEquipment],
] as const;

describe.each(writes)("the %s route", (_name, call, repo) => {
  it.each(["DIRECTOR", "DEPUTY"] as const)("lets a club %s through, attributed to their own account", async (role) => {
    signedInAs(role);
    const response = await call();
    expect(response.status).toBeLessThan(300);
    expect(repo()).toHaveBeenCalledTimes(1);
    expect(repo().mock.calls[0]![0]).toBe("club-1");
    expect(repo().mock.calls[0]!.find((argument) => argument && typeof argument === "object" && "accountId" in argument)).toEqual({ accountId: "account-1" });
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("refuses a club %s with 403 and writes nothing", async (role) => {
    signedInAs(role);
    expect((await call()).status).toBe(403);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 404 to another club's director and to an Area Coordinator with no club role here", async () => {
    signedInAs("DIRECTOR", "club-2");
    expect((await call()).status).toBe(404);
    signedInAs(null);
    expect((await call()).status).toBe(404);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 401 to staff with no act-as, and to staff acting as another club's director", async () => {
    staffNotActing();
    expect((await call()).status).toBe(401);
    mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId: "club-2", userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
    expect((await call()).status).toBe(401);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 401 to staff acting as an Area Coordinator", async () => {
    mocks.currentStaffActingContext.mockResolvedValue({ role: "AREA_COORDINATOR", organizationId: null, userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect((await call()).status).toBe(401);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("lets staff acting as this club's director through, by user and act-as, and marks a Clubs Administrator", async () => {
    actingAsDirector();
    expect((await call()).status).toBeLessThan(300);
    expect(repo().mock.calls[0]).toContainEqual({ userId: "staff-1", actAsId: "act-1" });
    actingAsDirector("club-1", { viaClubsAdministrator: true });
    expect((await call()).status).toBeLessThan(300);
    expect(repo().mock.calls[1]).toContainEqual({ userId: "staff-1", actAsId: "act-1", viaClubsAdministrator: true });
  });

  it("answers 404 and writes nothing while the club has not switched equipment on", async () => {
    signedInAs("DIRECTOR");
    mocks.isClubFeatureEnabled.mockResolvedValue(false);
    expect((await call()).status).toBe(404);
    expect(mocks.isClubFeatureEnabled).toHaveBeenCalledWith("club-1", "club-equipment");
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 429 when rate limited, before writing", async () => {
    signedInAs("DIRECTOR");
    mocks.rateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    expect((await call()).status).toBe(429);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("refuses a cross-origin request before any check", async () => {
    mocks.rejectCrossOriginRequest.mockReturnValue(new Response(null, { status: 403 }));
    expect((await call()).status).toBe(403);
    expect(mocks.currentStaffActingContext).not.toHaveBeenCalled();
  });
});

describe("what the routes accept", () => {
  it.each([
    ["an empty name", { ...item, name: "  " }],
    ["a name over 80 characters", { ...item, name: "x".repeat(81) }],
    ["a name with a control character", { ...item, name: "Ten\u0001t" }],
    ["a count of zero", { ...item, quantity: 0 }],
    ["a count as text", { ...item, quantity: "4" }],
    ["a fractional count", { ...item, quantity: 1.5 }],
    ["an unknown condition", { ...item, condition: "BROKEN" }],
    ["an extra field (a photo, a person)", { ...item, photoUrl: "https://example.test/a.jpg" }],
  ])("answers 400 to adding an item with %s", async (_label, body) => {
    signedInAs("DIRECTOR");
    expect((await POST(json("POST", "", body), params)).status).toBe(400);
    expect(mocks.createClubEquipmentItem).not.toHaveBeenCalled();
  });

  it("passes trimmed text and turns a blank place or note into null", async () => {
    signedInAs("DIRECTOR");
    await POST(json("POST", "", { ...item, name: "  Six-person   tent ", location: "   " }), params);
    expect(mocks.createClubEquipmentItem.mock.calls[0]![1]).toEqual({ name: "Six-person tent", quantity: 4, condition: "GOOD", location: null });
  });

  it.each([
    ["no change", {}],
    ["an extra field", { name: "A", email: "a@example.test" }],
  ])("answers 400 to changing an item with %s", async (_label, body) => {
    signedInAs("DIRECTOR");
    expect((await PATCH(json("PATCH", "/item-1", body), itemParams)).status).toBe(400);
    expect(mocks.updateClubEquipmentItem).not.toHaveBeenCalled();
  });

  it.each([
    ["no person", { quantity: 1, dueDate: "2026-11-20" }],
    ["no due date", { borrowerMemberId: "m1", quantity: 1 }],
    ["a due date that is not a date", { borrowerMemberId: "m1", quantity: 1, dueDate: "2026-02-31" }],
    ["a count of zero", { borrowerMemberId: "m1", quantity: 0, dueDate: "2026-11-20" }],
    ["an extra field", { borrowerMemberId: "m1", quantity: 1, dueDate: "2026-11-20", borrowerName: "Someone" }],
  ])("answers 400 to lending with %s", async (_label, body) => {
    signedInAs("DIRECTOR");
    expect((await LEND(json("POST", "/item-1/loans", body), itemParams)).status).toBe(400);
    expect(mocks.lendClubEquipment).not.toHaveBeenCalled();
  });

  it("answers 400 to a return with no or an unknown condition", async () => {
    signedInAs("DIRECTOR");
    expect((await RETURN(json("POST", "/loans/loan-1/return", {}), loanParams)).status).toBe(400);
    expect((await RETURN(json("POST", "/loans/loan-1/return", { condition: "LOST" }), loanParams)).status).toBe(400);
    expect(mocks.returnClubEquipment).not.toHaveBeenCalled();
  });

  it("maps the repository's refusals to 400, 409 and 404", async () => {
    signedInAs("DIRECTOR");
    const { ClubEquipmentError } = await import("@/modules/club-equipment/repository");
    const lend = () => LEND(json("POST", "/item-1/loans", { borrowerMemberId: "m1", quantity: 1, dueDate: "2026-11-20" }), itemParams);
    mocks.lendClubEquipment.mockRejectedValueOnce(new ClubEquipmentError("NOT_ENOUGH_AVAILABLE", "none"));
    expect((await lend()).status).toBe(409);
    mocks.lendClubEquipment.mockRejectedValueOnce(new ClubEquipmentError("DUE_IN_PAST", "past"));
    expect((await lend()).status).toBe(400);
    mocks.lendClubEquipment.mockRejectedValueOnce(new ClubEquipmentError("MEMBER_NOT_FOUND", "none"));
    expect((await lend()).status).toBe(404);
    mocks.returnClubEquipment.mockRejectedValueOnce(new ClubEquipmentError("ALREADY_RETURNED", "back"));
    expect((await RETURN(json("POST", "/loans/loan-1/return", { condition: "GOOD" }), loanParams)).status).toBe(409);
    mocks.deleteClubEquipmentItem.mockRejectedValueOnce(new ClubEquipmentError("ITEM_OUT", "out"));
    expect((await DELETE(json("DELETE", "/item-1"), itemParams)).status).toBe(409);
    mocks.updateClubEquipmentItem.mockRejectedValueOnce(new ClubEquipmentError("ITEM_NOT_FOUND", "none"));
    expect((await PATCH(json("PATCH", "/item-1", { quantity: 2 }), itemParams)).status).toBe(404);
  });
});

describe("the equipment page", () => {
  it("is named Equipment and loans", () => {
    expect(metadata.title).toBe("Equipment and loans");
  });

  it.each(["DIRECTOR", "DEPUTY"] as const)("shows the page to a club %s, with the overdue list", async (role) => {
    signedInAs(role);
    const html = renderToStaticMarkup((await ClubEquipmentPage(params)) as ReactElement);
    expect(html).toContain("Six-person tent");
    expect(html).toContain("Overdue (1)");
    expect(html).toContain("7 days late");
    expect(html).toContain("3 of 4");
    expect(html).toContain("Ann Example");
  });

  it("shows the page to staff acting as this club's director", async () => {
    actingAsDirector();
    expect(await ClubEquipmentPage(params)).not.toBeNull();
    expect(mocks.loadClubEquipment).toHaveBeenCalledTimes(1);
  });

  it("is not found when the club has not switched equipment on, and for a registrar", async () => {
    signedInAs("DIRECTOR");
    mocks.loadClubEquipment.mockResolvedValue(null);
    await expect(ClubEquipmentPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
    signedInAs("REGISTRAR");
    mocks.loadClubEquipment.mockImplementation(async (_id: string, capabilities: { editProfile: boolean }) => (capabilities.editProfile ? list : null));
    await expect(ClubEquipmentPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("loads nothing for staff acting as an Area Coordinator", async () => {
    mocks.currentStaffActingContext.mockResolvedValue({ role: "AREA_COORDINATOR", organizationId: null, userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect(await ClubEquipmentPage(params)).toBeNull();
    expect(mocks.loadClubEquipment).not.toHaveBeenCalled();
  });

  it.each([
    ["another club's director", () => signedInAs("DIRECTOR", "club-2")],
    ["an Area Coordinator", () => signedInAs(null)],
    ["staff who are not acting", staffNotActing],
  ])("loads nothing for %s", async (_name, arrange) => {
    arrange();
    expect(await ClubEquipmentPage(params)).toBeNull();
    expect(mocks.loadClubEquipment).not.toHaveBeenCalled();
  });
});

describe("the equipment screen", () => {
  const fairList = { ...list, items: [{ ...list.items[0]!, condition: "FAIR" as const }] };
  const render = (value: typeof list) => renderToStaticMarkup(createElement(ClubEquipment, { list: value as never, organizationId: "club-1" }));

  it("starts the take-back condition at the item's own condition, so a plain take-back does not downgrade it", () => {
    const html = render(fairList);
    const returnSelect = /<select id="return-loan-1">.*?<\/select>/.exec(html)?.[0] ?? "";
    expect(returnSelect).toMatch(/<option value="FAIR" selected="">Fair<\/option>/);
    expect(returnSelect).not.toMatch(/<option value="GOOD" selected/);
  });

  it("shows how late a loan is as the shared coral Late chip, in the loan and the overdue list", () => {
    const html = render(list);
    expect(html.match(/<span class="status-chip coral">7 days late<\/span>/g)).toHaveLength(2);
  });

  it("explains an empty roster with a link to the Roster page instead of an empty select", () => {
    const html = render({ ...list, people: [] });
    expect(html).toContain('href="/account/clubs/club-1/roster"');
    expect(html).toContain("no one to lend to");
    expect(html).not.toContain("Choose someone");
  });
});
