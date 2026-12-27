import { beforeEach, describe, expect, it, vi } from "vitest";

/** Who may show their photo to other members: opt-in, adults only, one "no photo" answer. Synthetic ids only. */
const mocks = vi.hoisted(() => ({
  db: {
    attendeeAccount: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
    attendeeAccountPersonLink: { findMany: vi.fn() },
    clubRosterMember: { findMany: vi.fn() },
    memberProfilePhoto: { findUnique: vi.fn() },
    youthAccount: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
  minor: vi.fn(), matched: vi.fn(), sameName: vi.fn(), names: vi.fn(), registration: vi.fn(), trees: vi.fn(), audit: vi.fn(), file: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.db }));
vi.mock("@/modules/profile-photos/member-photos", () => ({
  MemberPhotoError: class extends Error { constructor(public code: string, message: string) { super(message); } },
}));
vi.mock("@/modules/youth-accounts/gate", () => ({ isMinorYouth: mocks.minor }));
vi.mock("@/modules/youth-accounts/roster-match", () => ({ allAccountNames: mocks.names, rosterMatchedMinorAccountIds: mocks.matched }));
vi.mock("@/modules/event-adults/repository", () => ({ matchPeopleByEmailAndName: mocks.sameName }));
vi.mock("@/modules/background-checks/repository", () => ({ registrationMinorPersonIds: mocks.registration }));
vi.mock("@/modules/people/person-tree", async (original) => ({
  ...await original<typeof import("@/modules/people/person-tree")>(),
  loadPersonTrees: mocks.trees,
}));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));
vi.mock("@/modules/events/asset-response", () => ({ eventAssetResponse: mocks.file }));

import { getPhotoSharing, setPhotoSharing, sharedPhotoResponse, sharedPhotoVersions } from "@/modules/profile-photos/shared-photos";

const uploadedAt = new Date("2027-01-01T00:00:00Z");
const owner = { id: "a1", email: "a1@example.test", displayName: "Alex Kim", firstName: "Alex", lastName: "Kim", showPhotoToMembers: true, memberProfilePhoto: { uploadedAt } };

beforeEach(() => {
  vi.resetAllMocks();
  const db = mocks.db;
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => unknown) => run(db));
  db.attendeeAccount.findMany.mockResolvedValue([owner]);
  db.attendeeAccount.findFirst.mockResolvedValue({ id: "a1" });
  db.attendeeAccount.findUnique.mockResolvedValue(owner);
  db.attendeeAccount.updateMany.mockResolvedValue({ count: 1 });
  db.attendeeAccountPersonLink.findMany.mockResolvedValue([]);
  db.clubRosterMember.findMany.mockResolvedValue([]);
  db.memberProfilePhoto.findUnique.mockResolvedValue({ thumbStorageKey: "thumb-key" });
  db.youthAccount.findMany.mockResolvedValue([]);
  db.$queryRaw.mockResolvedValue([{ thumbStorageKey: "thumb-key" }]);
  mocks.minor.mockReturnValue(false);
  mocks.matched.mockResolvedValue(new Set());
  mocks.sameName.mockResolvedValue(new Map());
  mocks.names.mockResolvedValue(new Map());
  mocks.registration.mockResolvedValue(new Set());
  mocks.trees.mockImplementation(async (_client: unknown, ids: string[]) => new Map(ids.map((id) => [id, new Set([id])])));
  mocks.file.mockImplementation(async () => new Response("bytes"));
});

const linkTo = (personId: string) => mocks.db.attendeeAccountPersonLink.findMany.mockResolvedValue([{ accountId: "a1", personId }]);
const youthRow = (personId: string) => mocks.db.clubRosterMember.findMany.mockResolvedValue([{ personId, attendeeType: "YOUTH", reportedAge: null }]);
const refusals: [string, () => void][] = [
  ["a youth account", () => {
    mocks.db.youthAccount.findMany.mockResolvedValue([{ accountId: "a1", sealedBirthDate: "sealed" }]);
    mocks.minor.mockReturnValue(true);
  }],
  ["an account matching an under-18 on a roster", () => mocks.matched.mockResolvedValue(new Set(["a1"]))],
  ["a youth roster row under a merged person record", () => {
    linkTo("p1");
    mocks.trees.mockResolvedValue(new Map([["p1", new Set(["p1", "p2"])]]));
    youthRow("p2");
  }],
  ["a linked person a registration shows as under 18", () => {
    linkTo("p1");
    mocks.trees.mockResolvedValue(new Map([["p1", new Set(["p1", "p2"])]]));
    mocks.registration.mockResolvedValue(new Set(["p2"]));
  }],
  ["an unlinked account whose own email and name are on a youth roster row", () => {
    mocks.sameName.mockResolvedValue(new Map([["a1", ["p4"]]]));
    youthRow("p4");
  }],
  ["an unlinked account whose own email and name are registered under 18", () => {
    mocks.sameName.mockResolvedValue(new Map([["a1", ["p3"]]]));
    mocks.registration.mockResolvedValue(new Set(["p3"]));
  }],
];

describe("showing a photo to other members", () => {
  it("asks only for accounts that opted in, are usable and have a photo", async () => {
    expect(await sharedPhotoVersions(["a1", "a1"])).toEqual(new Map([["a1", uploadedAt.getTime()]]));
    expect(mocks.db.attendeeAccount.findMany.mock.calls[0]![0].where).toMatchObject({
      id: { in: ["a1"] }, showPhotoToMembers: true, status: "ACTIVE", disabledAt: null,
      memberProfilePhoto: { is: { thumbStorageKey: { not: null } } },
    });
  });

  it("lets a parent through when the under-18 row is another name at their email", async () => {
    // The email and name match returns no record, so the child's row is never looked at.
    mocks.sameName.mockResolvedValue(new Map([["a1", []]]));
    mocks.registration.mockImplementation(async (ids: string[]) => new Set(ids.filter((id) => id === "child")));
    expect((await sharedPhotoVersions(["a1"])).size).toBe(1);
  });

  it("matches an unlinked account by the names it has had too", async () => {
    mocks.names.mockResolvedValue(new Map([["a1", ["Alex Before"]]]));
    await sharedPhotoVersions(["a1"]);
    expect(mocks.sameName.mock.calls[0]![1]).toMatchObject([{ id: "a1", pastNames: ["Alex Before"] }]);
    const { matchPeopleByEmailAndName } = await vi.importActual<typeof import("@/modules/event-adults/repository")>("@/modules/event-adults/repository");
    const client = { person: { findMany: vi.fn().mockResolvedValue([{ id: "old", firstName: "Alex", lastName: "Before", normalizedEmail: "a1@example.test" }]) } };
    const match = async (pastNames?: string[]) => (await matchPeopleByEmailAndName(client as never, [{ ...owner, pastNames }])).get("a1");
    expect(await match(["Alex Before"])).toEqual(["old"]);
    expect(await match()).toEqual([]);
  });

  it("asks each question once however many accounts there are", async () => {
    mocks.db.attendeeAccount.findMany.mockResolvedValue(["a1", "a2", "a3"].map((id) => ({ ...owner, id })));
    mocks.matched.mockResolvedValue(new Set(["a2"]));
    expect([...(await sharedPhotoVersions(["a1", "a2", "a3"])).keys()]).toEqual(["a1", "a3"]);
    for (const query of [mocks.db.youthAccount.findMany, mocks.db.attendeeAccountPersonLink.findMany, mocks.db.clubRosterMember.findMany, mocks.sameName, mocks.registration, mocks.matched, mocks.trees]) {
      expect(query).toHaveBeenCalledTimes(1);
    }
  });

  it.each(refusals)("never shows %s, and does not offer the choice", async (_name, arrange) => {
    arrange();
    expect((await sharedPhotoVersions(["a1"])).size).toBe(0);
    expect((await sharedPhotoResponse("a1")).status).toBe(404);
    expect(await getPhotoSharing("a1")).toBeNull();
    await expect(setPhotoSharing("a1", true)).rejects.toMatchObject({ code: "NOT_ADULT" });
    expect(mocks.db.attendeeAccount.updateMany).not.toHaveBeenCalled();
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it("answers the same for no viewer match, no opt-in and no photo, and never lets a photo be kept", async () => {
    const none = await (await sharedPhotoResponse(null)).text();
    mocks.db.attendeeAccount.findMany.mockResolvedValue([]);
    const off = await sharedPhotoResponse("a1");
    expect(off.status).toBe(404);
    expect(await off.text()).toBe(none);
    expect(off.headers.get("cache-control")).toContain("no-store");
    mocks.db.attendeeAccount.findMany.mockResolvedValue([owner]);
    const shown = await sharedPhotoResponse("a1");
    expect(shown.status).toBe(200);
    expect(shown.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(mocks.file.mock.calls[0]![0]).toMatchObject({ storageKey: "thumb-key" });
  });

  it("turns off without any check, and on only beside a stored photo", async () => {
    mocks.minor.mockResolvedValue(true);
    await setPhotoSharing("a1", false);
    expect(mocks.db.attendeeAccount.updateMany).toHaveBeenCalledWith({ where: { id: "a1" }, data: { showPhotoToMembers: false } });
    mocks.minor.mockReturnValue(false);
    mocks.matched.mockResolvedValue(new Set());
    mocks.db.$queryRaw.mockResolvedValue([]);
    await expect(setPhotoSharing("a1", true)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
