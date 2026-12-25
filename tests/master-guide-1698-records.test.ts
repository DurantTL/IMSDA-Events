import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** "Already on file" on a Master Guide checklist (#1698): who may see it and what it shows. Synthetic data only. */

const mocks = vi.hoisted(() => ({
  prisma: {
    masterGuideCandidate: { findFirst: vi.fn() },
    clubRosterMember: { findFirst: vi.fn() },
    honorInstructor: { findMany: vi.fn() },
  },
  available: vi.fn(),
  statuses: vi.fn(),
  training: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/master-guide/repository", () => ({ masterGuideAvailable: mocks.available }));
vi.mock("@/modules/background-checks/repository", () => ({ clubPortalComplianceStatuses: mocks.statuses }));
vi.mock("@/modules/staff-training/repository", () => ({ loadStaffTraining: mocks.training }));

import { MasterGuideRecords } from "@/components/master-guide-records";
import { loadCandidateRelatedRecords } from "@/modules/master-guide/related-records";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

const now = new Date("2026-12-22T15:00:00.000Z");
const director = clubCapabilities("DIRECTOR");
const load = (capabilities = director) => loadCandidateRelatedRecords("club-1", "cand-1", capabilities, now);
const taught = (name: string) => ({ offering: { honors: [{ honor: { name } }] } });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.available.mockResolvedValue(true);
  mocks.prisma.masterGuideCandidate.findFirst.mockResolvedValue({ personId: "person-1" });
  mocks.prisma.clubRosterMember.findFirst.mockResolvedValue({ id: "member-1", attendeeType: "ADULT" });
  mocks.statuses.mockResolvedValue({ "member-1": { state: "CLEAR" }, "member-2": { state: "NOT_COMPLIANT" } });
  mocks.training.mockResolvedValue({ clubYear: "2026-27", people: [
    { personId: "person-1", records: [{ id: "r1", label: "Basic Staff", completedOn: "2026-03-01", signedOffBy: "Sam Sample" }] },
    { personId: "person-2", records: [{ id: "r2", label: "Director", completedOn: "2026-03-01" }] },
  ] });
  mocks.prisma.honorInstructor.findMany.mockResolvedValue([
    { event: { name: "Sample Weekend", endsAt: new Date("2026-05-03T03:00:00.000Z"), timezone: "America/Chicago" }, classes: [taught("Knot Tying"), taught("Knot Tying")] },
  ]);
});

describe("records already on file", () => {
  it("shows only this candidate's screening status, training and past honor classes", async () => {
    const records = await load();
    expect(records).toEqual({
      screening: "CLEAR",
      training: [{ id: "r1", label: "Basic Staff", completedOn: "2026-03-01", expiresOn: null }],
      honorClasses: [{ eventName: "Sample Weekend", honorName: "Knot Tying", eventEndedOn: "2026-05-02" }],
    });
    expect(mocks.prisma.honorInstructor.findMany.mock.calls[0]![0].where).toEqual({ personId: "person-1", revokedAt: null, event: { endsAt: { lt: now } } });
    expect(mocks.prisma.masterGuideCandidate.findFirst.mock.calls[0]![0].where).toEqual({ id: "cand-1", organizationId: "club-1" });
  });

  it("gives a deputy the same, and a registrar or reporter nothing without reading anything", async () => {
    expect(await load(clubCapabilities("DEPUTY"))).not.toBeNull();
    for (const role of ["REGISTRAR", "REPORTER"] as const) {
      vi.clearAllMocks();
      expect(await load(clubCapabilities(role))).toBeNull();
      expect(mocks.statuses).not.toHaveBeenCalled();
      expect(mocks.prisma.masterGuideCandidate.findFirst).not.toHaveBeenCalled();
    }
  });

  it("gives nothing while the feature is off, or for another club's candidate", async () => {
    mocks.available.mockResolvedValueOnce(false);
    expect(await load()).toBeNull();
    mocks.prisma.masterGuideCandidate.findFirst.mockResolvedValueOnce(null);
    expect(await load()).toBeNull();
    expect(mocks.statuses).not.toHaveBeenCalled();
  });

  it("shows no screening status for someone who is not an adult on this year's roster", async () => {
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValueOnce({ id: "member-1", attendeeType: "CHILD" });
    expect((await load())!.screening).toBe("NOT_ADULT");
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValueOnce(null);
    expect((await load())!.screening).toBe("NOT_ADULT");
  });

  it("leaves training out when the club has not switched it on", async () => {
    mocks.training.mockResolvedValue(null);
    const records = (await load())!;
    expect(records.training).toBeNull();
    const html = renderToStaticMarkup(createElement(MasterGuideRecords, { organizationId: "club-1", records }));
    expect(html).toContain("Sterling Volunteers: Clear");
    expect(html).toContain("Knot Tying");
    expect(html).not.toContain("staff-training");
  });

  it("links to the training records and says when nothing is found", () => {
    const html = renderToStaticMarkup(createElement(MasterGuideRecords, { organizationId: "club-1", records: { screening: "NO_RECORD", training: [], honorClasses: [] } }));
    expect(html).toContain('href="/account/clubs/club-1/staff-training"');
    expect(html).toContain("None recorded.");
    expect(html).toContain("None found.");
  });
});
