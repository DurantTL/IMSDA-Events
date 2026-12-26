import type { ComponentProps, ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** "Who is coming" and photos on the attendee community. Synthetic data only. */

const db = vi.hoisted(() => ({
  event: { findUnique: vi.fn(), findFirst: vi.fn() },
  eventPhoto: { findMany: vi.fn() },
  registration: { findMany: vi.fn() },
  attendeeAccount: { findMany: vi.fn() },
  networkingProfile: { findFirst: vi.fn(), findMany: vi.fn() },
  networkingSpot: { findMany: vi.fn() },
  networkingMeeting: { findMany: vi.fn() },
  networkingBlock: { findMany: vi.fn() },
}));
const mocks = vi.hoisted(() => ({ photosOn: vi.fn(), adults: vi.fn(), community: vi.fn(), moderated: vi.fn(async () => new Set<string>()) }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NOT_FOUND"); },
  redirect: () => { throw new Error("REDIRECT"); },
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/",
}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/components/brand-link", () => ({ BrandLink: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => ({ user: null }) }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({
  getCurrentAttendee: async () => ({ account: { id: "acct-a", verifiedEmail: "avery@example.org", displayName: "Avery" }, via: "attendee" }),
}));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({ requireAttendeeSignInStep: vi.fn() }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ attendeeSignInRedirectPath: vi.fn() }));
vi.mock("@/modules/attendee-accounts/registrations-repository", () => ({ matchingRegistrationIdsForVerifiedEmail: async () => ["reg-a"] }));
vi.mock("@/modules/youth-accounts/social", () => ({ mayUseSocialFeatures: () => true }));
vi.mock("@/modules/attendee-accounts/event-hub-repository", () => ({
  getAttendeeEventHub: async () => ({ event: { name: "Sample Retreat", slug: "sample-retreat" }, announcements: [] }),
  getStaffEventHubPreview: vi.fn(),
}));
vi.mock("@/modules/community/repository", () => ({ getAttendeeCommunity: mocks.community, getStaffCommunityPreview: vi.fn(), moderatedPhotoIds: mocks.moderated }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: mocks.photosOn }));
vi.mock("@/modules/event-photos/consent", () => ({ withdrawEndedPhotoPermissions: vi.fn(), permittedChildren: vi.fn() }));
vi.mock("@/modules/event-photos/age", () => ({ accountIsKnownMinor: async () => false }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ generalHelpEmail: "help@example.org" }) }));
vi.mock("@/modules/event-adults/repository", () => ({ findAdultSelvesAtEvent: mocks.adults }));

import { AttendeeCommunityBoard } from "@/components/attendee-community-board";
import AttendeeCommunityPage from "@/app/(public)/account/events/[eventSlug]/community/page";
import { recentEventPhotos, RECENT_EVENT_PHOTOS } from "@/modules/event-photos/domain";

const community = {
  eventId: "event-1", eventName: "Sample Retreat", closed: false, closesAt: "2027-07-01T17:00:00.000Z", expired: false, deletesAt: "2028-07-01T17:00:00.000Z",
  settings: { isEnabled: true, allowNewPosts: true, allowReplies: true, conductVersion: 1, conductText: "Be kind.", retentionDays: 90 },
  participation: { conductAccepted: true, notificationPreference: "NONE" },
  posts: [], nextPostCursor: null, notifications: [],
};
const event = { id: "event-1", slug: "sample-retreat", name: "Sample Retreat", helpEmail: null, startsAt: new Date("2027-06-01T14:00:00Z"), endsAt: new Date("2027-06-03T22:00:00Z"), timezone: "America/Chicago" };
const mine = { id: "prof-a", attendeeAccountId: "acct-a", displayName: "Avery", headline: "", interests: "", church: "", removedAt: null, withdrawnAt: null };
const blake = { id: "prof-b", attendeeAccountId: "acct-b", displayName: "Blake Example", headline: "Loves hiking", interests: "", church: "Sample Church" };
const casey = { id: "prof-c", attendeeAccountId: "acct-c", displayName: "Casey Blocked", headline: "", interests: "", church: "" };

type Photo = { id: string; status: string; takenDown?: boolean; own?: boolean };
let photos: Photo[];

const row = (photo: Photo) => ({
  id: photo.id, caption: `Caption ${photo.id}`, createdAt: new Date("2027-06-02T12:00:00Z"), uploader: { displayName: photo.own ? "Avery" : "Blake Example" },
  childrenShown: "NONE", status: photo.status, recheckRequiredAt: null, takedowns: photo.takenDown ? [{ id: "t" }] : [],
});

const render = async () => renderToStaticMarkup((await AttendeeCommunityPage({
  params: Promise.resolve({ eventSlug: "sample-retreat" }), searchParams: Promise.resolve({}),
})) as ReactElement);

/** What the page hands the board, which also travels to the browser. */
async function boardProps() {
  const page = (await AttendeeCommunityPage({ params: Promise.resolve({ eventSlug: "sample-retreat" }), searchParams: Promise.resolve({}) })) as ReactElement<{ children: unknown[] }>;
  const board = page.props.children.find((child) => (child as ReactElement | null)?.type === AttendeeCommunityBoard) as ReactElement<ComponentProps<typeof AttendeeCommunityBoard>>;
  return board.props;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-05-01T00:00:00Z"));
  photos = [
    { id: "shared", status: "APPROVED" },
    { id: "pending-other", status: "PENDING" },
    { id: "taken-down", status: "APPROVED", takenDown: true },
    { id: "waiting-own", status: "PENDING", own: true },
    { id: "refused-own", status: "REJECTED", own: true },
  ];
  mocks.community.mockResolvedValue(community);
  mocks.photosOn.mockResolvedValue(true);
  mocks.adults.mockImplementation(async (_client: unknown, accounts: Array<{ id: string }>) =>
    new Map(accounts.map((account) => [account.id, { personId: `person-${account.id}`, personIds: [`person-${account.id}`] }])));
  db.event.findFirst.mockResolvedValue(event);
  db.event.findUnique.mockResolvedValue(event);
  db.registration.findMany.mockResolvedValue([{ id: "reg-a", status: "CONFIRMED" }]);
  // Applies the two filters that decide whose photos come back, as the database would.
  db.eventPhoto.findMany.mockImplementation(async ({ where }: { where: { uploaderAccountId?: string; status?: string; takedowns?: unknown } }) =>
    photos.filter((photo) => where.uploaderAccountId
      ? photo.own
      : !photo.own && photo.status === where.status && !(where.takedowns && photo.takenDown)).map(row));
  db.attendeeAccount.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => ({ id, email: `${id}@example.org` })));
  db.networkingProfile.findFirst.mockImplementation(async ({ where }: { where: { attendeeAccountId?: string } }) => (where.attendeeAccountId === "acct-a" ? mine : null));
  db.networkingProfile.findMany.mockImplementation(async ({ where }: { where: { removedAt?: unknown } }) => (where.removedAt ? [] : [blake, casey]));
  db.networkingBlock.findMany.mockResolvedValue([{ blockerAccountId: "acct-c", blockedAccountId: "acct-a" }]);
  db.networkingSpot.findMany.mockResolvedValue([]);
  db.networkingMeeting.findMany.mockResolvedValue([]);
});

describe("who is coming", () => {
  it("lists the networking page's people, without anyone blocked, and counts only them", async () => {
    const html = await render();
    for (const text of ["Who is coming", "Blake Example", "Loves hiking", "Sample Church", "1 in networking", "See everyone", "/account/networking/event-1"]) expect(html).toContain(text);
    expect(html).not.toContain("Casey");
    expect(html).not.toContain("2 in networking");
    expect(html).not.toContain("Join networking");
  });

  it("lists nobody until the viewer has joined", async () => {
    db.networkingProfile.findFirst.mockResolvedValue(null);
    const html = await render();
    expect(html).toContain("Join networking to see other adults");
    expect(html).toContain(">Join networking</a>");
    expect(html).not.toContain("See everyone");
    expect(html).not.toContain("Blake Example</strong>");
  });

  it("is absent for a viewer who may not take part, with no reason given", async () => {
    mocks.adults.mockResolvedValue(new Map());
    const html = await render();
    expect(html).not.toContain("Who is coming");
    expect(html).not.toContain("networking");
  });

  it("is absent when networking is off", async () => {
    db.event.findFirst.mockImplementation(async ({ where }: { where: { modules?: unknown } }) => (where.modules ? null : event));
    db.networkingProfile.findFirst.mockResolvedValue(null);
    expect(await render()).not.toContain("Who is coming");
  });

  it("leaves the page up when the list cannot be read", async () => {
    db.networkingBlock.findMany.mockRejectedValue(new Error("synthetic"));
    const html = await render();
    expect(html).toContain("Start a conversation");
    expect(html).not.toContain("Who is coming");
  });
});

describe("event photos in the community", () => {
  it("shows approved photos and the viewer's own with its status, never others' unapproved or taken-down ones", async () => {
    const html = await render();
    for (const text of ["Recent photos", "Caption shared", "Caption waiting-own", "Waiting for event staff to review it", "Share a photo", "I am 18 or older"]) expect(html).toContain(text);
    for (const id of ["pending-other", "taken-down", "refused-own"]) expect(html).not.toContain(id);
  });

  it("has no photos and no upload when the module is off", async () => {
    mocks.photosOn.mockResolvedValue(false);
    const html = await render();
    for (const text of ["Recent photos", "Share a photo", "Open event photos"]) expect(html).not.toContain(text);
  });

  it.each([
    ["past deleting its posts", { closed: true, expired: true }],
    ["not open yet", { settings: { ...community.settings, isEnabled: false } }],
    ["waiting on the agreement", { participation: { ...community.participation, conductAccepted: false } }],
  ])("offers no upload while the community is %s", async (_label, over) => {
    mocks.community.mockResolvedValue({ ...community, ...over });
    const html = await render();
    expect(html).not.toContain("Share a photo");
    expect(html).not.toContain("Recent photos");
    expect((await boardProps()).photos).toMatchObject({ recent: [], canUpload: false, href: "/account/events/sample-retreat/photos" });
  });

  it("keeps Recent photos on a read-only community, with no upload", async () => {
    mocks.community.mockResolvedValue({ ...community, closed: true });
    const html = await render();
    expect(html).toContain("Recent photos");
    expect(html).not.toContain("Share a photo");
    expect(html).toContain("is read-only");
    expect((await boardProps()).photos).toMatchObject({ canUpload: false });
    expect((await boardProps()).photos!.recent.map((photo) => photo.id).sort()).toEqual(["shared", "waiting-own"]);
  });

  it("leaves off a photo whose community post the event team hid", async () => {
    mocks.moderated.mockResolvedValueOnce(new Set(["shared"]));
    const { photos: passed } = await boardProps();
    expect(passed!.recent.map((photo) => photo.id)).not.toContain("shared");
  });

  it("passes the board the photos while the feed is usable", async () => {
    const { photos: passed } = await boardProps();
    expect(passed!.canUpload).toBe(true);
    expect(passed!.recent.map((photo) => photo.id).sort()).toEqual(["shared", "waiting-own"]);
  });

  it("leaves the page up when photos cannot be read", async () => {
    db.eventPhoto.findMany.mockRejectedValue(new Error("synthetic"));
    const html = await render();
    expect(html).toContain("Start a conversation");
    expect(html).not.toContain("Share a photo");
  });

  it("keeps the newest few", () => {
    const shared = Array.from({ length: 20 }, (_, index) => ({ id: `p${index}`, createdAt: `2027-06-02T12:${String(index).padStart(2, "0")}:00.000Z` }));
    const recent = recentEventPhotos({ shared, mine: [] });
    expect(recent).toHaveLength(RECENT_EVENT_PHOTOS);
    expect(recent[0]!.id).toBe("p19");
  });
});
