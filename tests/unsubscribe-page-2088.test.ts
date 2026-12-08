import { createElement } from "react";
import { renderWithSeededBranding } from "./support/seeded-branding";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/components/public-bar-help", () => ({ PublicBarHelp: () => null }));
vi.mock("@/modules/system-admin/branding", () => import("./support/seeded-branding").then((m) => m.seededBrandingModule()));

const mocks = vi.hoisted(() => ({ resolveUnsubscribeToken: vi.fn(), getAnnouncementOptOutState: vi.fn() }));
vi.mock("@/modules/communications/email-preferences-repository", () => ({
  resolveUnsubscribeToken: mocks.resolveUnsubscribeToken,
  getAnnouncementOptOutState: mocks.getAnnouncementOptOutState,
}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    event: { findUnique: async () => ({ name: "Synthetic Event" }) },
    organization: { findUnique: async () => ({ name: "Synthetic Club" }) },
  }),
}));

import UnsubscribePage from "@/app/(public)/unsubscribe/[token]/page";

async function render(subject: Record<string, unknown>, state: { event: boolean; club: boolean; all: boolean }, done?: string) {
  mocks.resolveUnsubscribeToken.mockResolvedValue({ email: "avery@example.test", eventId: "", ...subject });
  mocks.getAnnouncementOptOutState.mockResolvedValue(state);
  const element = await UnsubscribePage({ params: Promise.resolve({ token: "t".repeat(43) }), searchParams: Promise.resolve({ done }) });
  return renderWithSeededBranding(createElement("div", null, element));
}

describe("the unsubscribe page for a club link (#2088)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("offers the calendar choice first on a calendar reminder's link", async () => {
    const markup = await render({ organizationId: "club-1", calendar: true }, { event: false, club: false, all: false });
    expect(markup).toContain("Stop calendar reminders from Synthetic Club");
    expect(markup).toContain("Stop all IMAdventist announcements and reminders");
    expect(markup).not.toContain("Stop messages from");
    expect(markup).not.toContain("Start getting");
  });

  it("offers an undo for the calendar choice, naming the calendar reminders", async () => {
    const markup = await render({ organizationId: "club-1", calendar: true }, { event: false, club: true, all: false });
    expect(markup).toContain("You are not getting calendar reminders from Synthetic Club.");
    expect(markup).toContain("Start getting calendar reminders from Synthetic Club again");
  });

  for (const [name, subject] of [["calendar", { organizationId: "club-1", calendar: true }], ["club message", { organizationId: "club-1" }]] as const) {
    it(`says what is stopped and labels the undo generally when everything is stopped, on a ${name} link`, async () => {
      const markup = await render(subject, { event: false, club: false, all: true });
      expect(markup).toContain("You are not getting club messages, calendar reminders or IMAdventist announcements.");
      expect(markup).toContain("Start getting announcements and reminders again");
      expect(markup).not.toMatch(/Start getting (calendar reminders|messages) from/);
    });
  }

  it("keeps the club-message wording on a club message's link", async () => {
    const markup = await render({ organizationId: "club-1" }, { event: false, club: true, all: false });
    expect(markup).toContain("Start getting messages from Synthetic Club again");
  });
});
