import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #1788 (Caleb, 2026-11-09): staff acting as an Area Coordinator see what a coordinator sees and may do exactly two
 * things that change data: email a club-form link, and change shared club report layouts. Every other coordinator
 * change needs the coordinator's own account. This pins that list, so a new change route under the coordinator's API
 * has to be added here on purpose. The two coordinator exports (#1760 roster, #1761 Monthly Records) are POST routes
 * that change no club data: they only read and write an audit entry, under the staff user and the act-as, so acting
 * staff may use them like the coordinator's other reads.
 */

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ currentStaffActingContext: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({}) }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: async () => ({ account: null, via: null, sessionId: null }) }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: vi.fn() }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));

import { resolveAreaCoordinatorViewer } from "@/modules/club-forms/access";
import { requireAreaCoordinatorToggleActor } from "@/modules/event-modules/scoped-toggle";
import { currentAreaCoordinator } from "@/modules/organizations/area-coordinators";
import { requireTltDirectorStaffingActor } from "@/modules/event-staffing/access";
import { currentTltDirector } from "@/modules/tlt-directory/access";
import { resolveCoordinatorReportActor } from "@/modules/reporting/club-report-api";

const API_ROOT = join(process.cwd(), "app/api/attendee/area-clubs");

/** Each coordinator route that changes data, the check it must use, and whether that check lets staff acting as a coordinator in. */
const WRITE_ROUTES: Record<string, { gate: string; actingStaff: "allowed" | "refused" }> = {
  "[organizationId]/forms/links/route.ts": { gate: "requireAreaCoordinatorViewer", actingStaff: "allowed" },
  "events/[eventId]/report-columns/route.ts": { gate: "resolveCoordinatorReportActor", actingStaff: "allowed" },
  "events/[eventId]/attendance-points/route.ts": { gate: "requireAreaCoordinatorPointsActor", actingStaff: "refused" },
  "events/[eventId]/debrief/route.ts": { gate: "requireAreaCoordinatorDebriefActor", actingStaff: "refused" },
  "events/[eventId]/budget/route.ts": { gate: "requireAreaCoordinatorBudgetToggleActor", actingStaff: "refused" },
  "events/[eventId]/budget/lines/route.ts": { gate: "requireAreaCoordinatorBudgetActor", actingStaff: "refused" },
  "events/[eventId]/staffing/route.ts": { gate: "requireAreaCoordinatorStaffingToggleActor", actingStaff: "refused" },
  "events/[eventId]/staffing/activities/route.ts": { gate: "requireAreaCoordinatorStaffingActor", actingStaff: "refused" },
  "events/[eventId]/staffing/assignments/route.ts": { gate: "requireAreaCoordinatorStaffingActor", actingStaff: "refused" },
  // Baptism follow-up (#1680): the switch, the lead addresses and each name's status all use the shared tool-switch check.
  "events/[eventId]/baptism-follow-up/route.ts": { gate: "requireAreaCoordinatorToggleActor", actingStaff: "refused" },
  "events/[eventId]/baptism-follow-up/settings/route.ts": { gate: "requireAreaCoordinatorToggleActor", actingStaff: "refused" },
  "events/[eventId]/baptism-follow-up/[followUpId]/route.ts": { gate: "requireAreaCoordinatorToggleActor", actingStaff: "refused" },
  // Recognitions (#1683): the one narrow write an Area Coordinator has (switch the tool, list, mark and undo their own marks, scan; no rename or switching off a recognition, Caleb, Dec 7), the coordinator's own account only.
  "events/[eventId]/recognitions/route.ts": { gate: "requireAreaCoordinatorRecognitionActor", actingStaff: "refused" },
  "events/[eventId]/recognitions/settings/route.ts": { gate: "requireAreaCoordinatorToggleActor", actingStaff: "refused" },
  "events/[eventId]/recognitions/marks/route.ts": { gate: "requireAreaCoordinatorRecognitionActor", actingStaff: "refused" },
  "events/[eventId]/recognitions/scan/route.ts": { gate: "requireAreaCoordinatorRecognitionActor", actingStaff: "refused" },
  "events/[eventId]/club-teachers/route.ts": { gate: "requireAreaCoordinatorTeacherActor", actingStaff: "refused" },
  "events/[eventId]/event-scoring/route.ts": { gate: "requireAreaCoordinatorScoringActor", actingStaff: "refused" },
  "events/[eventId]/inspections/route.ts": { gate: "requireAreaCoordinatorScoringActor", actingStaff: "refused" },
  "events/[eventId]/inspections/import/route.ts": { gate: "requireAreaCoordinatorScoringActor", actingStaff: "refused" },
  "team-permissions/[permissionId]/route.ts": { gate: "currentAreaCoordinator", actingStaff: "refused" },
  // Gate mode (#1684): the switch, the lookup and the arrival log are the coordinator's own account only; acting staff use Check-in instead.
  "events/[eventId]/gate/route.ts": { gate: "requireAreaCoordinatorToggleActor", actingStaff: "refused" },
  "events/[eventId]/gate/lookup/route.ts": { gate: "requireAreaCoordinatorToggleActor", actingStaff: "refused" },
  "events/[eventId]/gate/arrival/route.ts": { gate: "requireAreaCoordinatorToggleActor", actingStaff: "refused" },
  // Email drafts (#2248): the coordinator's own account only; acting staff use the staff message builder.
  "message-drafts/route.ts": { gate: "requireAreaDraftAccess", actingStaff: "refused" },
  "message-drafts/preview/route.ts": { gate: "requireAreaDraftAccess", actingStaff: "refused" },
  "message-drafts/[draftId]/route.ts": { gate: "requireAreaDraftAccess", actingStaff: "refused" },
  "message-drafts/[draftId]/test-send/route.ts": { gate: "requireAreaDraftAccess", actingStaff: "refused" },
  "message-drafts/[draftId]/duplicate/route.ts": { gate: "requireAreaDraftAccess", actingStaff: "refused" },
  "message-drafts/[draftId]/send-preview/route.ts": { gate: "requireAreaDraftAccess", actingStaff: "refused" },
  "message-drafts/[draftId]/send/route.ts": { gate: "requireAreaDraftAccess", actingStaff: "refused" },
  // Exports (#1760, #1761): POST only for the cross-site check; they write only the audit log, never club data.
  "roster-export/route.ts": { gate: "resolveAreaCoordinatorViewer", actingStaff: "allowed" },
  "records-export/route.ts": { gate: "resolveAreaCoordinatorViewer", actingStaff: "allowed" },
  // The TLT directory (#1686): the TLT director's own account only; acting staff have no access at all, not even to read.
  "tlt-directory/profile/route.ts": { gate: "tltDirectorRequest", actingStaff: "refused" },
  "tlt-directory/lists/route.ts": { gate: "tltDirectorRequest", actingStaff: "refused" },
  "tlt-directory/export/route.ts": { gate: "tltDirectorRequest", actingStaff: "refused" },
  // Master Guide approval (#1698): the coordinator's own account only.
  "master-guide/approve/route.ts": { gate: "requireAreaCoordinatorApprover", actingStaff: "refused" },
  // Monthly Record item review (#1701): the coordinator's own account only.
  "monthly-records/item-review/route.ts": { gate: "requireAreaCoordinatorApprover", actingStaff: "refused" },
  // Adventurer monthly report review: the coordinator's own account only.
  "adventurer-reports/review/route.ts": { gate: "requireAreaCoordinatorApprover", actingStaff: "refused" },
  // Custom honors (Caleb, 2026-12-14): the coordinator's own account only; acting staff add honors in the Honor catalog.
  "honors/route.ts": { gate: "currentAreaCoordinator", actingStaff: "refused" },
  "tlt-directory/suggestion/route.ts": { gate: "tltDirectorRequest", actingStaff: "refused" },
  "tlt-directory/move-up/route.ts": { gate: "tltDirectorRequest", actingStaff: "refused" },
  // TLT staffing (#1678): the TLT director's own account only.
  // A club-made form shared with the coordinator (#2099): a POST for the audited CSV; the coordinator's own account with a live grant only.
  "shared-forms/[formId]/csv/route.ts": { gate: "requireMadeFormHelper", actingStaff: "refused" },
  "tlt-staffing/[eventId]/assignments/route.ts": { gate: "requireTltDirectorStaffingActor", actingStaff: "refused" },
};

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? routeFiles(path) : name === "route.ts" ? [path] : [];
  });
}

const acting = { userId: "u-staff", staffSessionId: "s-1", actAsId: "act-1", role: "AREA_COORDINATOR" as const, organizationId: null, expiresAt: new Date("2026-11-09T20:00:00.000Z") };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.currentStaffActingContext.mockResolvedValue(acting);
});

describe("what staff acting as an Area Coordinator may change", () => {
  it("lists every coordinator route that changes data", () => {
    const writes = routeFiles(API_ROOT)
      .filter((path) => /export (const|async function|function) (POST|PUT|PATCH|DELETE)\b/.test(readFileSync(path, "utf8")))
      .map((path) => relative(API_ROOT, path).split("\\").join("/"))
      .sort();
    expect(writes).toEqual(Object.keys(WRITE_ROUTES).sort());
  });

  it.each(Object.entries(WRITE_ROUTES))("%s uses its expected check", (file, { gate }) => {
    const source = readFileSync(join(API_ROOT, file), "utf8");
    expect(source).toContain(`await ${gate}(`);
    // No route reads the act-as itself: the named check is the only way in.
    expect(source).not.toContain("currentStaffActingContext");
  });

  it("allows exactly the club-form link email, the shared report layouts and the two audited exports", () => {
    const allowed = Object.entries(WRITE_ROUTES).filter(([, route]) => route.actingStaff === "allowed").map(([file]) => file);
    expect(allowed).toEqual(["[organizationId]/forms/links/route.ts", "events/[eventId]/report-columns/route.ts", "roster-export/route.ts", "records-export/route.ts"]);
  });

  it("lets acting staff send a club-form link, recorded under the staff user and the act-as", async () => {
    expect(await resolveAreaCoordinatorViewer()).toEqual({ kind: "AREA_COORDINATOR", actor: { kind: "STAFF_ACTING", userId: "u-staff", actAsId: "act-1" } });
  });

  it("lets acting staff change shared report layouts, recorded under the staff user and the act-as", async () => {
    expect(await resolveCoordinatorReportActor()).toEqual({ kind: "act-as", userId: "u-staff", actAsId: "act-1" });
  });

  it("keeps the Clubs Administrator marker on both", async () => {
    mocks.currentStaffActingContext.mockResolvedValue({ ...acting, viaClubsAdministrator: true });
    expect(await resolveAreaCoordinatorViewer()).toMatchObject({ actor: { viaClubsAdministrator: true } });
    expect(await resolveCoordinatorReportActor()).toMatchObject({ viaClubsAdministrator: true });
  });

  it("refuses acting staff on the tool switches and team permission decisions", async () => {
    // Club teachers, camporee scoring and attendance points all go through this one check.
    await expect(requireAreaCoordinatorToggleActor()).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(await currentAreaCoordinator()).toBeNull();
  });

  it("gives acting staff no access to the TLT directory or its event staffing routes", async () => {
    expect(await currentTltDirector()).toBeNull();
    await expect(requireTltDirectorStaffingActor()).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
  });

  it("allows nothing when the act-as is for a club director or has ended", async () => {
    mocks.currentStaffActingContext.mockResolvedValue({ ...acting, role: "CLUB_DIRECTOR", organizationId: "org-1" });
    expect(await resolveAreaCoordinatorViewer()).toBeNull();
    expect(await resolveCoordinatorReportActor()).toBeNull();
    mocks.currentStaffActingContext.mockResolvedValue(null);
    expect(await resolveAreaCoordinatorViewer()).toBeNull();
    expect(await resolveCoordinatorReportActor()).toBeNull();
  });
});
