import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const db = {
  $transaction: vi.fn(),
  registrationFormVersion: { findMany: vi.fn() },
  honorOffering: { count: vi.fn() },
  honorInstructor: { findFirst: vi.fn() },
  honorInstructorClass: { deleteMany: vi.fn(), createMany: vi.fn() },
  honorInstructorTrack: { findMany: vi.fn(), count: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
};
const mocks = vi.hoisted(() => ({ effective: new Set<string>(), classes: [] as Array<{ id: string; label: string }> }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/events/selection", () => ({ resolveEventContext: async () => ({ event: { id: "event-1" }, permissions: ["CONFIGURE_EVENT"] }) }));
vi.mock("@/modules/event-modules/service", () => ({ moduleState: async () => ({ effective: mocks.effective }) }));
vi.mock("@/modules/communications/account-email", () => ({ isAccountEmailConfigured: () => true, getAccountEmailSender: vi.fn() }));
vi.mock("@/components/honors-views-strip", () => ({ HonorsViewsStrip: () => createElement("nav", { "data-strip": true }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import HonorInstructorsPage from "@/app/(workspace)/more/honors/instructors/page";
import { HonorsInstructorsWorkspace } from "@/components/honors-instructors-workspace";
import * as repository from "@/modules/honors/instructor-repository";
import { eventHasTrainingTracks } from "@/modules/honors/instructor-tracks";

beforeEach(() => {
  vi.clearAllMocks();
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => unknown) => run(db));
  db.registrationFormVersion.findMany.mockResolvedValue([]);
  db.honorInstructor.findFirst.mockResolvedValue({ id: "ins-1" });
  db.honorInstructorTrack.findMany.mockResolvedValue([{ choice: "Old Track" }]);
  mocks.effective = new Set();
});

describe("a held track the form no longer offers", () => {
  it("shows on the staff row, checked and marked", () => {
    const html = renderToStaticMarkup(createElement(HonorsInstructorsWorkspace, {
      eventId: "event-1", classes: [], tracks: [], honors: false, emailConfigured: true,
      initialInstructors: [{ id: "ins-1", name: "Tia Sample", email: "tia@example.test", emailFromClubRecord: false, hasEmail: true, status: "ACCEPTED", sentAt: null, readyToInvite: false, sterlingCurrent: true, sterlingState: "CURRENT", offeringIds: [], tracks: ["Old Track"], classChangeEmails: "DAILY" }],
    }));
    expect(html).toMatch(/<input[^>]*checked=""[^>]*\/>Old Track \(no longer on the form\)/);
  });

  it("can be kept or removed on save, while a new unknown one is refused", async () => {
    await repository.setHonorInstructorClasses("event-1", "ins-1", [], "staff-1", ["Old Track"]);
    expect(db.honorInstructorTrack.deleteMany).toHaveBeenCalledWith({ where: { instructorId: "ins-1", choice: { notIn: ["Old Track"] } } });
    await expect(repository.setHonorInstructorClasses("event-1", "ins-1", [], "staff-1", ["Old Track", "Made Up"]))
      .rejects.toMatchObject({ code: "TRACK_NOT_FOUND" });
  });
});

describe("an event whose form was taken down", () => {
  it("stays track-capable while anyone holds a track", async () => {
    db.honorInstructorTrack.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    await expect(eventHasTrainingTracks("event-1")).resolves.toBe(true);
    expect(db.honorInstructorTrack.count).toHaveBeenCalledWith({ where: { instructor: { eventId: "event-1", revokedAt: null } } });
    await expect(eventHasTrainingTracks("event-1")).resolves.toBe(false);
  });
});

describe("the Honors pages strip on Instructors", () => {
  async function strip() {
    vi.spyOn(repository, "listHonorInstructors").mockResolvedValue({ instructors: [], classes: mocks.classes, tracks: [{ value: "Guide", label: "Guide" }] });
    const element = await HonorInstructorsPage({ searchParams: Promise.resolve({}) }) as ReactElement;
    return renderToStaticMarkup(element).includes("data-strip");
  }

  it("follows the Honors module, not the number of classes", async () => {
    mocks.effective = new Set(["honors"]);
    await expect(strip()).resolves.toBe(true);
    mocks.effective = new Set();
    await expect(strip()).resolves.toBe(false);
  });
});
