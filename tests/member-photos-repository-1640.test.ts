import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(),
  member: null as null | Record<string, unknown>,
  links: 0,
  switchOn: true,
}));
const audit = vi.hoisted(() => ({ writeAuditLog: vi.fn() }));

const keyOf = (where: Row) => String(where.attendeeAccountId ?? where.rosterMemberId);
const memberProfilePhoto = {
  findUnique: vi.fn(async ({ where }: { where: Row }) => state.rows.get(keyOf(where)) ?? null),
  createMany: vi.fn(async ({ data }: { data: Row[] }) => {
    for (const row of data) if (!state.rows.has(keyOf(row))) state.rows.set(keyOf(row), { ...row });
  }),
  update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
    const row = { ...state.rows.get(keyOf(where)), ...data };
    state.rows.set(keyOf(where), row);
    return row;
  }),
  updateMany: vi.fn(async () => ({ count: 0 })),
};
const transaction = vi.fn((callback: (tx: unknown) => Promise<unknown>) => callback({ memberProfilePhoto, $queryRaw: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    $transaction: transaction,
    memberProfilePhoto,
    platformSettings: { findUnique: vi.fn(async () => ({ clubMemberPhotosEnabled: state.switchOn })) },
    clubRosterMember: { findFirst: vi.fn(async () => state.member), findMany: vi.fn(async () => []) },
    attendeeAccountPersonLink: { count: vi.fn(async () => state.links), findMany: vi.fn(async () => []) },
  }),
}));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: audit.writeAuditLog }));

import {
  MemberPhotoError,
  getMemberPhotoState,
  removeOwnAccountPhoto,
  removeRosterMemberPhotoByDirector,
  saveOwnAccountPhoto,
  saveRosterMemberPhoto,
} from "@/modules/profile-photos/member-photos";

let root: string;
const files = async () => readdir(path.join(root, "profile-photos")).catch(() => [] as string[]);
const photo = () => sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 20, g: 90, b: 150 } } }).jpeg().toBuffer();
const director = { kind: "account", accountId: "acct-dir" } as const;

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "member-photos-"));
  process.env.ASSET_STORAGE_DIR = root;
});
afterAll(async () => {
  delete process.env.ASSET_STORAGE_DIR;
  await rm(root, { recursive: true, force: true });
});
beforeEach(async () => {
  vi.clearAllMocks();
  state.rows.clear();
  state.member = { id: "m1", attendeeType: "ADULT", reportedAge: null, personId: "p1" };
  state.links = 0;
  state.switchOn = true;
  await rm(path.join(root, "profile-photos"), { recursive: true, force: true });
});

describe("attendee account photos (#1640)", () => {
  it("stores two files, audits the add and later the removal, and deletes the files", async () => {
    const saved = await saveOwnAccountPhoto("acct-1", await photo());
    expect(await files()).toHaveLength(2);
    expect(await getMemberPhotoState({ kind: "account", id: "acct-1" })).toMatchObject({ hasPhoto: true, version: saved.version });
    expect(audit.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "MEMBER_PHOTO_ADDED", entityId: "acct-1" }), expect.anything());
    expect(await removeOwnAccountPhoto("acct-1")).toBe(true);
    expect(await files()).toHaveLength(0);
    expect(audit.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "MEMBER_PHOTO_REMOVED" }), expect.anything());
    expect(await removeOwnAccountPhoto("acct-1")).toBe(false);
  });

  it("rejects a file that is not an image and stores nothing", async () => {
    await expect(saveOwnAccountPhoto("acct-1", new TextEncoder().encode("not an image at all"))).rejects.toMatchObject({ code: "UNREADABLE" });
    expect(await files()).toHaveLength(0);
  });
});

describe("director-added photos (#1640)", () => {
  it("stores the photo with the director's name and the consent version, and audits it", async () => {
    await saveRosterMemberPhoto("club-1", "m1", await photo(), director, "Dana Director");
    expect(await getMemberPhotoState({ kind: "roster", id: "m1" })).toMatchObject({ hasPhoto: true, addedByName: "Dana Director" });
    expect(audit.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "MEMBER_PHOTO_ADDED", entityType: "ClubRosterMember", metadata: expect.objectContaining({ consentTextVersion: expect.any(String) }) }),
      expect.anything(),
    );
    expect(await files()).toHaveLength(2);
  });

  it.each(["YOUTH", "UNDERAGE"])("refuses a %s row and stores nothing", async (attendeeType) => {
    state.member = { id: "m1", attendeeType, reportedAge: null, personId: null };
    await expect(saveRosterMemberPhoto("club-1", "m1", await photo(), director, "Dana")).rejects.toMatchObject({ code: "NOT_ADULT" });
    expect(await files()).toHaveLength(0);
    expect(state.rows.size).toBe(0);
  });

  it("refuses an adult row with a reported age under 18", async () => {
    state.member = { id: "m1", attendeeType: "ADULT", reportedAge: 16, personId: null };
    await expect(saveRosterMemberPhoto("club-1", "m1", await photo(), director, "Dana")).rejects.toMatchObject({ code: "NOT_ADULT" });
  });

  it("refuses while the switch is off", async () => {
    state.switchOn = false;
    await expect(saveRosterMemberPhoto("club-1", "m1", await photo(), director, "Dana")).rejects.toMatchObject({ code: "SWITCHED_OFF" });
    expect(await files()).toHaveLength(0);
  });

  it("refuses a person who has an account", async () => {
    state.links = 1;
    await expect(saveRosterMemberPhoto("club-1", "m1", await photo(), director, "Dana")).rejects.toBeInstanceOf(MemberPhotoError);
  });

  it("refuses a member of another club (not found)", async () => {
    state.member = null;
    await expect(saveRosterMemberPhoto("club-2", "m1", await photo(), director, "Dana")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lets the director remove it, deleting the files", async () => {
    await saveRosterMemberPhoto("club-1", "m1", await photo(), director, "Dana");
    state.member = { id: "m1" };
    expect(await removeRosterMemberPhotoByDirector("club-1", "m1", director)).toBe(true);
    expect(await files()).toHaveLength(0);
  });

  it("an account's own save replaces nothing on the roster row and clears no label", async () => {
    await saveOwnAccountPhoto("acct-1", await photo());
    expect(await getMemberPhotoState({ kind: "account", id: "acct-1" })).toMatchObject({ addedByName: null });
  });
});
