import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const prisma = {
  attendeeAccount: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
  user: { findFirst: vi.fn() },
  clubRosterMember: { findMany: vi.fn() },
  clubDirectorGrant: { findMany: vi.fn() },
  messageOutbox: { create: vi.fn(), findUnique: vi.fn() },
};
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prisma }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://example.test" }) }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn(), logInfo: vi.fn() }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => true,
  getAccountEmailSender: () => ({ name: "IMAdventist", address: "no-reply@example.test", replyTo: null }),
}));
const processQueue = vi.fn();
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: (input: unknown) => processQueue(input) }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "IMAdventist" }) }));
// Birth dates are plain in this test; the sealing has its own tests.
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDateOrNull: (value: string | null) => value }));
const matched = vi.fn();
vi.mock("@/modules/youth-accounts/roster-match", async (original) => ({
  ...await original<typeof import("@/modules/youth-accounts/roster-match")>(),
  matchedMinorRows: () => matched(),
}));

const { sendSupportReplyEmail } = await import("@/modules/support/support-reply-email");
const { clubYearFor } = await import("@/modules/club-rosters/domain");

const thisYear = clubYearFor(new Date());
const lastYear = clubYearFor(new Date(Date.now() - 365 * 86_400_000));
const child = "2014-01-01";
const account = (youth: object | null, extra: object = {}) => ({ id: "a1", email: "kid@example.test", displayName: "Sam Sample", youthMatchClearedAt: null, linkedUser: null, youthAccount: youth, ...extra });
const youthRow = { sealedBirthDate: child, parentEmail: "parent@example.test", approvedAt: new Date(), declinedAt: null, personId: "p1", organizationId: "o1" };
const rosterRow = (extra: object = {}) => ({
  clubYear: thisYear, personId: "p1", organizationId: "o1", attendeeType: "YOUTH", sealedBirthDate: child,
  contact: { email: "kid@example.test" }, parents: [] as { email: string }[], guardians: [] as { email: string }[], ...extra,
});
const directors = (...emails: string[]) => prisma.clubDirectorGrant.findMany.mockResolvedValue(emails.map((email) => ({ attendeeAccount: { email } })));
const reply = (youthCheck: { accountId: string | null; email: string | null } | null, recipient = "kid@example.test") => sendSupportReplyEmail({
  reportId: "r1", replyId: "y1", reference: "P-1", reply: "See you Sunday.", completed: false, recipient, canReadOnline: true, youthCheck,
});
const signedIn = () => reply({ accountId: "a1", email: "kid@example.test" });
const signedOut = (email = "kid@example.test") => reply({ accountId: null, email }, email);
const sentTo = () => prisma.messageOutbox.create.mock.calls.map(([input]) => input.data.recipientEmail);
const bodies = () => prisma.messageOutbox.create.mock.calls.map(([input]) => input.data.bodyTextSnapshot as string);
const held = { email: "held", copiedTo: null };
const minorAccount = (minor: boolean) => prisma.attendeeAccount.findUnique.mockResolvedValue(account({ ...youthRow, sealedBirthDate: minor ? child : "1990-01-01" }));

beforeEach(() => {
  vi.clearAllMocks();
  let next = 0;
  prisma.messageOutbox.create.mockImplementation(async () => ({ id: `m${++next}` }));
  prisma.messageOutbox.findUnique.mockResolvedValue({ status: "PENDING" });
  processQueue.mockImplementation(async ({ messageIds }: { messageIds: string[] }) => ({ sentIds: messageIds, failedIds: [] }));
  prisma.attendeeAccount.findUnique.mockResolvedValue(account(youthRow));
  // The roster-match query: an ordinary account with no role.
  prisma.attendeeAccount.findFirst.mockResolvedValue({ id: "a1" });
  prisma.attendeeAccount.findMany.mockResolvedValue([]);
  prisma.user.findFirst.mockResolvedValue(null);
  prisma.clubRosterMember.findMany.mockResolvedValue([]);
  prisma.clubDirectorGrant.findMany.mockResolvedValue([]);
  matched.mockResolvedValue([]);
});

describe("youth director replies to someone under 18", () => {
  it("copies the approved parent first and tells the sender", async () => {
    await expect(signedIn()).resolves.toEqual({ email: "sent", copiedTo: "parent" });
    expect(sentTo()).toEqual(["parent@example.test", "kid@example.test"]);
    expect(bodies()[0]).toContain("Sam Sample is under 18");
    expect(bodies()[0]).toContain("> See you Sunday.");
    expect(bodies()[1]).toContain("also being sent to your parent or guardian");
  });

  it("does not use a parent address that was never approved", async () => {
    prisma.attendeeAccount.findUnique.mockResolvedValue(account({ ...youthRow, approvedAt: null }));
    directors("director@example.test");
    await expect(signedIn()).resolves.toEqual({ email: "sent", copiedTo: "director" });
    expect(sentTo()).toEqual(["director@example.test", "kid@example.test"]);
  });

  it("uses this year's roster parent, never one only on last year's", async () => {
    prisma.attendeeAccount.findUnique.mockResolvedValue(account({ ...youthRow, parentEmail: null }));
    prisma.clubRosterMember.findMany.mockResolvedValue([
      rosterRow({ parents: [{ email: "new@example.test" }] }),
      rosterRow({ clubYear: lastYear, organizationId: "o0", parents: [{ email: "old@example.test" }] }),
    ]);
    await expect(signedIn()).resolves.toEqual({ email: "sent", copiedTo: "parent" });
    expect(sentTo()).toEqual(["new@example.test", "kid@example.test"]);
  });

  it("asks only for the current club's director", async () => {
    prisma.attendeeAccount.findUnique.mockResolvedValue(account({ ...youthRow, parentEmail: null, organizationId: "stale" }));
    prisma.clubRosterMember.findMany.mockResolvedValue([rosterRow(), rosterRow({ clubYear: lastYear, organizationId: "o0" })]);
    directors("director@example.test");
    await signedIn();
    expect(prisma.clubDirectorGrant.findMany.mock.calls[0][0].where.organizationId).toEqual({ in: ["o1"] });
  });

  it("emails nothing when no adult can be copied", async () => {
    prisma.attendeeAccount.findUnique.mockResolvedValue(account({ ...youthRow, parentEmail: null }));
    await expect(signedIn()).resolves.toEqual(held);
    expect(prisma.messageOutbox.create).not.toHaveBeenCalled();
  });

  it("holds the sender's email when the adult's copy fails", async () => {
    processQueue.mockImplementation(async ({ messageIds }: { messageIds: string[] }) => ({ sentIds: [], failedIds: messageIds }));
    await expect(signedIn()).resolves.toEqual(held);
    expect(sentTo()).toEqual(["parent@example.test"]);
  });

  it("goes ahead when the adult's copy is only queued", async () => {
    processQueue.mockResolvedValue({ sentIds: [], failedIds: [] });
    await expect(signedIn()).resolves.toEqual({ email: "queued", copiedTo: "parent" });
  });

  it("needs no copy when the reply is already going to the approved parent", async () => {
    await expect(reply({ accountId: "a1", email: "parent@example.test" }, "parent@example.test")).resolves.toEqual({ email: "sent", copiedTo: null });
    expect(sentTo()).toEqual(["parent@example.test"]);
  });

  it("emails nothing when the age check fails", async () => {
    prisma.attendeeAccount.findUnique.mockRejectedValue(new Error("down"));
    await expect(signedIn()).resolves.toEqual(held);
    expect(prisma.messageOutbox.create).not.toHaveBeenCalled();
  });

  it("recognizes a youth on a roster without a youth account", async () => {
    prisma.attendeeAccount.findUnique.mockResolvedValue(account(null));
    matched.mockResolvedValue([rosterRow({ parents: [{ email: "mum@example.test" }] })]);
    await expect(signedIn()).resolves.toEqual({ email: "sent", copiedTo: "parent" });
    expect(sentTo()).toEqual(["mum@example.test", "kid@example.test"]);
  });

  it("recognizes a signed-in youth whose account name differs from the roster", async () => {
    prisma.attendeeAccount.findUnique.mockResolvedValue(account(null));
    prisma.clubRosterMember.findMany.mockResolvedValue([rosterRow({ personId: null, parents: [{ email: "mum@example.test" }] })]);
    await expect(signedIn()).resolves.toEqual({ email: "sent", copiedTo: "parent" });
    expect(bodies()[0]).toContain("address listed for a young person");
    expect(bodies()[0]).not.toContain("Sam Sample");
  });

  it.each([
    ["an under-age staff row", "kid@example.test", { attendeeType: "UNDERAGE" }],
    ["last year's roster", "kid@example.test", { clubYear: lastYear }],
    ["a tagged address", "kid+club@example.test", {}],
  ])("recognizes a signed-out youth from %s", async (_name, email, extra) => {
    prisma.clubRosterMember.findMany.mockResolvedValue([rosterRow({ personId: null, parents: [{ email: "mum@example.test" }], ...extra })]);
    await expect(signedOut(email)).resolves.toEqual({ email: "sent", copiedTo: "parent" });
  });

  it.each([
    ["a birth date shows an adult", { sealedBirthDate: "1990-01-01" }],
    ["the address is a parent's", { parents: [{ email: "kid@example.test" }] }],
  ])("sends only the reply when %s", async (_name, extra) => {
    prisma.clubRosterMember.findMany.mockResolvedValue([rosterRow(extra)]);
    await expect(signedOut()).resolves.toEqual({ email: "sent", copiedTo: null });
  });

  it("does not check the roster for a director or an account staff cleared", async () => {
    prisma.attendeeAccount.findMany.mockResolvedValue([{ id: "a1", email: "kid@example.test" }]);
    prisma.attendeeAccount.findFirst.mockResolvedValue(null);
    prisma.attendeeAccount.findUnique.mockResolvedValue(account(null));
    prisma.clubRosterMember.findMany.mockResolvedValue([rosterRow()]);
    await expect(signedOut()).resolves.toEqual({ email: "sent", copiedTo: null });
    await expect(signedIn()).resolves.toEqual({ email: "sent", copiedTo: null });
  });

  it("treats a staff address as an adult's", async () => {
    prisma.user.findFirst.mockResolvedValue({ id: "u1" });
    prisma.clubRosterMember.findMany.mockResolvedValue([rosterRow()]);
    await expect(signedOut()).resolves.toEqual({ email: "sent", copiedTo: null });
  });

  it("needs no copy when a roster child's reply goes to their listed parent", async () => {
    prisma.attendeeAccount.findUnique.mockResolvedValue(account(null));
    matched.mockResolvedValue([rosterRow({ parents: [{ email: "mum@example.test" }] })]);
    await expect(reply({ accountId: "a1", email: "mum@example.test" }, "mum@example.test")).resolves.toEqual({ email: "sent", copiedTo: null });
    expect(sentTo()).toEqual(["mum@example.test"]);
  });

  it("recognizes a tagged version of a youth account's address when signed out", async () => {
    prisma.attendeeAccount.findMany.mockResolvedValue([{ id: "a1", email: "kid@example.test" }]);
    await expect(signedOut("kid+x@example.test")).resolves.toEqual({ email: "sent", copiedTo: "parent" });
  });

  it("still copies an adult for a roster youth who holds a club role", async () => {
    prisma.attendeeAccount.findUnique.mockResolvedValue(account(null));
    prisma.attendeeAccount.findFirst.mockResolvedValue(null);
    matched.mockResolvedValue([rosterRow({ parents: [{ email: "mum@example.test" }] })]);
    await expect(signedIn()).resolves.toEqual({ email: "sent", copiedTo: "parent" });
  });

  it("never takes a signed-out youth account's own address for a parent's", async () => {
    prisma.attendeeAccount.findMany.mockResolvedValue([{ id: "a1", email: "kid@example.test" }]);
    prisma.attendeeAccount.findUnique.mockResolvedValue(account({ ...youthRow, parentEmail: null }));
    prisma.clubRosterMember.findMany.mockResolvedValue([rosterRow({ parents: [{ email: "kid@example.test" }] })]);
    directors("director@example.test");
    await expect(signedOut()).resolves.toEqual({ email: "sent", copiedTo: "director" });
  });

  it("checks youth accounts before staff sign-ins", async () => {
    prisma.user.findFirst.mockResolvedValue({ id: "u1" });
    prisma.attendeeAccount.findMany.mockResolvedValue([{ id: "a1", email: "kid@example.test" }]);
    await expect(signedOut()).resolves.toEqual({ email: "sent", copiedTo: "parent" });
  });

  const chose = (copyTo: string) => sendSupportReplyEmail({
    reportId: "r1", replyId: "y1", reference: "P-1", reply: "See you Sunday.", completed: false, recipient: "kid@example.test", canReadOnline: true,
    youthCheck: { accountId: "a1", email: "kid@example.test" }, copyTo,
  });

  it("copies only the adult the replier chose", async () => {
    await expect(chose("Pastor@example.test")).resolves.toEqual({ email: "sent", copiedTo: "adult" });
    expect(sentTo()).toEqual(["pastor@example.test", "kid@example.test"]);
    expect(bodies()[1]).toContain("also being sent to another adult");
  });

  it("says who a chosen adult on file is", async () => {
    directors("director@example.test");
    await expect(chose("director@example.test")).resolves.toEqual({ email: "sent", copiedTo: "director" });
    expect(sentTo()).toEqual(["director@example.test", "kid@example.test"]);
  });

  it("never falls back to the automatic adult when the chosen copy fails", async () => {
    processQueue.mockImplementation(async ({ messageIds }: { messageIds: string[] }) => ({ sentIds: [], failedIds: messageIds }));
    await expect(chose("pastor@example.test")).resolves.toEqual(held);
    expect(sentTo()).toEqual(["pastor@example.test"]);
  });

  it("refuses the sender's own address as the adult", async () => {
    await expect(chose("kid+me@example.test")).resolves.toEqual(held);
    expect(prisma.messageOutbox.create).not.toHaveBeenCalled();
  });

  it("copies a chosen adult even when nothing shows the sender is under 18", async () => {
    minorAccount(false);
    await expect(chose("pastor@example.test")).resolves.toEqual({ email: "sent", copiedTo: "adult" });
    expect(bodies()[0]).toContain("is copying you on the reply");
    expect(bodies()[0]).not.toContain("Sam Sample");
  });

  it("accepts a parent on file whose address is also the child's roster contact", async () => {
    prisma.attendeeAccount.findUnique.mockResolvedValue(account({ ...youthRow, parentEmail: "mum@example.test" }));
    prisma.clubRosterMember.findMany.mockResolvedValue([rosterRow({ contact: { email: "mum@example.test" } })]);
    await expect(chose("mum@example.test")).resolves.toEqual({ email: "sent", copiedTo: "parent" });
  });

  it("does not check requests for other teams", async () => {
    await expect(reply(null)).resolves.toEqual({ email: "sent", copiedTo: null });
    expect(prisma.attendeeAccount.findUnique).not.toHaveBeenCalled();
  });
});
