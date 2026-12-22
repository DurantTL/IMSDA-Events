import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const findMany = vi.fn();
const getCurrentAttendee = vi.fn();
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: () => getCurrentAttendee() }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ honorInstructor: { findMany } }) }));

import { clubPortalNavItems, clubShellNavigation, flattenNavItems } from "@/modules/club-rosters/portal-nav";
import { showsTeachingLink } from "@/modules/honors/club-teaching";
import { hasTeachingAssignment } from "@/modules/honors/instructor-repository";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

const base = "/account/clubs/club-1";
const capabilities = clubCapabilities("DIRECTOR");

describe("Teaching in the club menu", () => {
  it("is left out unless the person has an assignment", () => {
    expect(flattenNavItems(clubPortalNavItems({ base, role: "DIRECTOR", capabilities })).some((item) => item.label === "Teaching")).toBe(false);
  });

  it("is a pill under Events, keeping the same tabs (rule L15)", () => {
    const without = clubShellNavigation(clubPortalNavItems({ base, role: "DIRECTOR", capabilities }));
    const items = clubShellNavigation(clubPortalNavItems({ base, role: "DIRECTOR", capabilities, teaching: true }));
    expect(items.map((item) => item.label)).toEqual(without.map((item) => item.label));
    const events = items.find((item) => item.label === "Events");
    expect(events?.href).toBe(`${base}/events`);
    expect(events?.pills?.map((pill) => pill.href)).toEqual([`${base}/events`, "/account/instructor"]);
    expect(without.find((item) => item.label === "Events")?.pills).toBeUndefined();
  });
});

describe("hasTeachingAssignment", () => {
  const account = { id: "account-1", verifiedEmail: " Lead@Example.org " };
  const now = new Date("2027-02-01T12:00:00Z");

  beforeEach(() => findMany.mockReset());

  it("looks only at this account's accepted rows and invites to its own email, never removed ones", async () => {
    findMany.mockResolvedValue([]);
    await expect(hasTeachingAssignment(account, now)).resolves.toBe(false);
    expect(findMany.mock.calls[0]![0].where).toEqual({
      revokedAt: null,
      AND: [{ OR: [{ classes: { some: {} } }, { tracks: { some: {} } }] }],
      OR: [
        { attendeeAccountId: "account-1", acceptedAt: { not: null } },
        { email: "lead@example.org", acceptedAt: null },
      ],
    });
  });

  it("ends when the class roster closes", async () => {
    findMany.mockResolvedValue([{ event: { endsAt: new Date("2027-01-01T12:00:00Z") } }]);
    await expect(hasTeachingAssignment(account, now)).resolves.toBe(false);
    findMany.mockResolvedValue([{ event: { endsAt: new Date("2027-03-01T12:00:00Z") } }]);
    await expect(hasTeachingAssignment(account, now)).resolves.toBe(true);
  });
});

describe("showsTeachingLink", () => {
  const own = { account: { id: "account-1", verifiedEmail: "lead@example.org" }, via: "attendee" };

  beforeEach(() => {
    findMany.mockReset();
    findMany.mockResolvedValue([{ event: { endsAt: new Date("2999-01-01T00:00:00Z") } }]);
    getCurrentAttendee.mockReset();
    getCurrentAttendee.mockResolvedValue(own);
  });

  it("shows for the person's own sign-in with an assignment", async () => {
    await expect(showsTeachingLink("ATTENDEE")).resolves.toBe(true);
  });

  it("never shows for staff acting as a club or switched into the account", async () => {
    await expect(showsTeachingLink("STAFF_ACTING")).resolves.toBe(false);
    getCurrentAttendee.mockResolvedValue({ ...own, via: "staff" });
    await expect(showsTeachingLink("ATTENDEE")).resolves.toBe(false);
    expect(findMany).not.toHaveBeenCalled();
  });
});
