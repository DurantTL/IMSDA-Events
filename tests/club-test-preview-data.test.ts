import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const db = {
  event: { findFirst: vi.fn() },
  eventLocation: { findMany: vi.fn() },
  registrationForm: { findFirst: vi.fn() },
};
const experience = vi.fn();

vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
vi.mock("@/modules/forms/public-repository", () => ({ getTestRegistrationExperience: (...args: unknown[]) => experience(...args) }));
vi.mock("@/modules/club-teams/settings-repository", () => ({ getTeamSettings: async () => null }));
vi.mock("@/modules/honors/enrollment-repository", () => ({ getRegistrationHonorsCatalog: async () => ({ memberRequirements: {}, sessions: [], offerings: [] }) }));
vi.mock("@/modules/club-registrations/repository", async () => ({
  clubEventSelect: {},
  clubLocationSelect: {},
  clubLocationView: (_event: unknown, location: { id: string; name: string }) => ({ id: location.id, name: location.name, phase: "DRAFT", open: false, full: true }),
  clubPhase: () => "DRAFT",
  eventAsksNoMoney: async () => true,
  locationSeatCounts: async () => new Map(),
  publishedClubForm: async () => null,
}));

import { getClubTestPreview } from "@/modules/club-registrations/test-preview";
import { formTemplates } from "@/modules/forms/definition";

const definition = formTemplates.find((template) => template.key === "honors_weekend")!.definition;

beforeEach(() => {
  db.event.findFirst.mockResolvedValue({ id: "event-1", name: "Honors", isPublished: false, startsAt: new Date("2027-03-05T18:00:00Z"), endsAt: new Date("2027-03-07T18:00:00Z"), timezone: "America/Chicago", registrationClosesOn: null });
  db.eventLocation.findMany.mockResolvedValue([{ id: "site-1", name: "Camp Heritage" }]);
  db.registrationForm.findFirst.mockResolvedValue({ name: "Form", createdAt: new Date("2026-01-01T00:00:00Z") });
  experience.mockResolvedValue({ form: { definition } });
});

describe("club director test data", () => {
  it("lets every location be picked on an unpublished event, and says what clubs meet today", async () => {
    const preview = await getClubTestPreview("event-1", "form-1", "version-1");
    expect(preview?.workspace.locations).toMatchObject([{ id: "site-1", open: true, full: false, phase: "OPEN" }]);
    expect(preview?.notices).toEqual(["This event is not published, so clubs cannot see it yet.", "Full today: Camp Heritage."]);
  });

  it("asks for the form inside the event only, and shows nothing when it is not there", async () => {
    experience.mockResolvedValue(null);
    expect(await getClubTestPreview("event-1", "another-events-form", "version-1")).toBeNull();
    expect(experience).toHaveBeenCalledWith("event-1", "another-events-form", "version-1");
  });

  it("shows nothing for an event that clubs do not register for", async () => {
    db.event.findFirst.mockResolvedValue(null);
    expect(await getClubTestPreview("event-1", "form-1", "version-1")).toBeNull();
    expect(db.event.findFirst.mock.lastCall?.[0]).toMatchObject({ where: { id: "event-1", audience: "CLUB", billingMode: "DEFERRED_ORGANIZATION_INVOICE" } });
  });
});
