import { beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";

/**
 * Delegate badges (#2047, slice 3): the signed badge token, which delegates get a badge, the PDF sheet, and how a scanned
 * badge is turned into a delegate. Synthetic names only.
 */
const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  listDelegates: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ constituencyDelegate: { findFirst: mocks.findFirst }, event: { findUnique: async () => ({ id: "event-1" }) } }) }));
vi.mock("@/modules/constituency-session/repository", () => ({ listDelegates: mocks.listDelegates, requireEvent: async () => undefined }));

import { createAttendeePassToken, verifyAttendeePassToken } from "@/modules/checkin/attendee-pass-token";
import { createClubPassToken } from "@/modules/checkin/club-pass-token";
import { renderBadgePdf, BADGES_PER_PAGE } from "@/modules/constituency-session/badge-pdf";
import { buildBadgeSheet, resolveBadgeScan } from "@/modules/constituency-session/badge-repository";
import { createDelegateBadgeToken, verifyDelegateBadgeToken } from "@/modules/constituency-session/badge-token";
import { BADGES_OVER_CAP_MESSAGE, MAX_BADGES_PER_SHEET, badgeFileKind, badgeQueryString, filterBadgeRows, hasBadgeFilters, parseBadgeFilters, type BadgeRow } from "@/modules/constituency-session/badges-domain";
import { extractDelegateBadgeToken } from "@/modules/constituency-session/shared";

const secret = "synthetic-badge-secret-that-is-long-enough-0001";
const source = { NODE_ENV: "test", ATTENDEE_PASS_SIGNING_SECRET: secret };
const row = (id: string, overrides: Partial<BadgeRow> = {}): BadgeRow => ({ id, firstName: "Sample", lastName: `Delegate${id}`, churchName: "Maple Grove", area: "North", delegateType: "REGULAR", ...overrides });

describe("the badge token", () => {
  it("round-trips the delegate for its own event and carries ids only", () => {
    const token = createDelegateBadgeToken({ eventId: "event-1", delegateId: "delegate-1" }, source);
    expect(token.startsWith("imsda-delegate.v1.")).toBe(true);
    expect(verifyDelegateBadgeToken(token, { expectedEventId: "event-1", source })).toEqual({ delegateId: "delegate-1" });
    const payload = JSON.parse(Buffer.from(token.split(".")[2]!, "base64url").toString("utf8"));
    expect(Object.keys(payload).sort()).toEqual(["d", "e", "t", "v"]);
  });

  it("refuses another event, a changed id, a wrong secret and junk", () => {
    const token = createDelegateBadgeToken({ eventId: "event-1", delegateId: "delegate-1" }, source);
    expect(() => verifyDelegateBadgeToken(token, { expectedEventId: "event-2", source })).toThrow(/another event/);
    const [prefix, version, payload, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ v: 1, t: "delegate", e: "event-1", d: "delegate-2" })).toString("base64url");
    expect(() => verifyDelegateBadgeToken([prefix, version, forged, sig].join("."), { expectedEventId: "event-1", source })).toThrow(/not valid/);
    expect(() => verifyDelegateBadgeToken(token, { expectedEventId: "event-1", source: { NODE_ENV: "test", ATTENDEE_PASS_SIGNING_SECRET: `${secret}-other` } })).toThrow(/not valid/);
    expect(() => verifyDelegateBadgeToken(`${prefix}.${version}.${payload}`, { expectedEventId: "event-1", source })).toThrow();
    expect(() => verifyDelegateBadgeToken("x".repeat(500), { expectedEventId: "event-1", source })).toThrow();
  });

  it("is not interchangeable with an attendee pass or a club pass", () => {
    const pass = createAttendeePassToken({ eventId: "event-1", attendeeId: "delegate-1", expiresAt: new Date("2099-01-01T00:00:00Z") }, source);
    const club = createClubPassToken({ eventId: "event-1", clubRegistrationId: "delegate-1", expiresAt: new Date("2099-01-01T00:00:00Z") }, source);
    expect(() => verifyDelegateBadgeToken(pass, { expectedEventId: "event-1", source })).toThrow();
    expect(() => verifyDelegateBadgeToken(club, { expectedEventId: "event-1", source })).toThrow();
    const badge = createDelegateBadgeToken({ eventId: "event-1", delegateId: "delegate-1" }, source);
    expect(() => verifyAttendeePassToken(badge, { expectedEventId: "event-1", source })).toThrow();
  });

  it("verifies with the previous secret while one rotates", () => {
    const token = createDelegateBadgeToken({ eventId: "event-1", delegateId: "delegate-1" }, source);
    const rotated = { NODE_ENV: "test", ATTENDEE_PASS_SIGNING_SECRET: `${secret}-new`, ATTENDEE_PASS_SIGNING_SECRET_PREVIOUS: secret };
    expect(verifyDelegateBadgeToken(token, { expectedEventId: "event-1", source: rotated })).toEqual({ delegateId: "delegate-1" });
  });

  it("is read from scanned text only when it is the token itself", () => {
    const token = createDelegateBadgeToken({ eventId: "event-1", delegateId: "delegate-1" }, source);
    expect(extractDelegateBadgeToken(`  ${token}\n`)).toBe(token);
    expect(extractDelegateBadgeToken(`https://example.test/?pass=${token}`)).toBeNull();
    expect(extractDelegateBadgeToken("imsda-pass.v1.abc.def")).toBeNull();
    expect(extractDelegateBadgeToken("Delegate Name")).toBeNull();
  });
});

describe("which delegates get a badge", () => {
  const rows = [row("1"), row("2", { delegateType: "AT_LARGE" }), row("3", { delegateType: "ALTERNATE", churchName: "Cedar  Hill" })];

  it("filters by type and by church, ignoring spacing and case in the church", () => {
    expect(filterBadgeRows(rows, { type: "", church: "" })).toHaveLength(3);
    expect(filterBadgeRows(rows, { type: "AT_LARGE", church: "" }).map((r) => r.id)).toEqual(["2"]);
    expect(filterBadgeRows(rows, { type: "", church: "cedar hill" }).map((r) => r.id)).toEqual(["3"]);
    expect(filterBadgeRows(rows, { type: "REGULAR", church: "Cedar Hill" })).toEqual([]);
  });

  it("ignores an unknown type in the address and builds the query without empty filters", () => {
    expect(parseBadgeFilters({ type: "ADMIN", church: " Maple Grove " })).toEqual({ type: "", church: "Maple Grove" });
    expect(parseBadgeFilters({ type: ["OBSERVER", "REGULAR"] })).toEqual({ type: "OBSERVER", church: "" });
    expect(hasBadgeFilters({ type: "", church: "" })).toBe(false);
    expect(badgeQueryString({ type: "", church: "" }, { event: "e1" })).toBe("?event=e1");
    expect(badgeQueryString({ type: "AT_LARGE", church: "" })).toBe("?type=AT_LARGE");
    expect(badgeFileKind({ type: "AT_LARGE", church: "Maple Grove" })).toBe("badges-at-large");
    expect(badgeFileKind({ type: "", church: "" })).toBe("badges");
  });
});

describe("the badge PDF", () => {
  const created = new Date("2027-09-01T12:00:00Z");

  it("puts six badges on a page and is the same bytes every time", async () => {
    const rows = Array.from({ length: BADGES_PER_PAGE + 1 }, (_, index) => row(String(index)));
    const first = await renderBadgePdf(rows, (r) => `imsda-delegate.v1.${r.id}.sig`, created);
    const second = await renderBadgePdf(rows, (r) => `imsda-delegate.v1.${r.id}.sig`, created);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
    expect(Buffer.from(first).subarray(0, 5).toString()).toBe("%PDF-");
    expect((await PDFDocument.load(first)).getPageCount()).toBe(2);
  });

  it("does not fail on very long names or letters the font lacks", async () => {
    const odd = row("1", { firstName: "Ωmega ".repeat(20), lastName: "Ñandú-".repeat(30), churchName: "A very long church name ".repeat(12), area: "Area ".repeat(30) });
    const bytes = await renderBadgePdf([odd], () => createDelegateBadgeToken({ eventId: "event-1", delegateId: "d1" }, source), created);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  });
});

describe("building a sheet and reading a scan", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("ATTENDEE_PASS_SIGNING_SECRET", secret);
  });

  it("makes a PDF of only the chosen delegates and says how many", async () => {
    mocks.listDelegates.mockResolvedValue([row("1"), row("2", { delegateType: "OBSERVER" })]);
    const sheet = await buildBadgeSheet("event-1", { type: "OBSERVER", church: "" }, new Date("2027-09-01T12:00:00Z"));
    expect(sheet.badgeCount).toBe(1);
    expect(Buffer.from(sheet.pdf).subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("refuses a sheet over the cap with a plain 413, and builds one exactly at the cap", async () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => row(String(index)));
    mocks.listDelegates.mockResolvedValue(many(MAX_BADGES_PER_SHEET + 1));
    await expect(buildBadgeSheet("event-1", { type: "", church: "" })).rejects.toMatchObject({ code: "REQUEST_TOO_LARGE", status: 413, message: BADGES_OVER_CAP_MESSAGE });
    expect(BADGES_OVER_CAP_MESSAGE).toMatch(/Filter by delegate type or by church/);
    mocks.listDelegates.mockResolvedValue(many(MAX_BADGES_PER_SHEET));
    expect((await buildBadgeSheet("event-1", { type: "", church: "" })).badgeCount).toBe(MAX_BADGES_PER_SHEET);
  }, 60_000);

  it("answers plainly when nothing matches", async () => {
    mocks.listDelegates.mockResolvedValue([row("1")]);
    await expect(buildBadgeSheet("event-1", { type: "AT_LARGE", church: "" })).rejects.toMatchObject({ code: "DELEGATE_NOT_FOUND", status: 404 });
  });

  it("turns a good badge into its delegate, and refuses everything else in plain words", async () => {
    mocks.findFirst.mockResolvedValue({ id: "delegate-1" });
    const token = createDelegateBadgeToken({ eventId: "event-1", delegateId: "delegate-1" });
    await expect(resolveBadgeScan("event-1", token)).resolves.toEqual({ delegateId: "delegate-1" });
    expect(mocks.findFirst).toHaveBeenCalledWith({ where: { id: "delegate-1", eventId: "event-1" }, select: { id: true } });
    await expect(resolveBadgeScan("event-2", token)).rejects.toMatchObject({ code: "BADGE_INVALID", message: "That badge is for another event." });
    await expect(resolveBadgeScan("event-1", "Delegate Name")).rejects.toMatchObject({ code: "BADGE_INVALID", status: 400 });
    await expect(resolveBadgeScan("event-1", `${token}x`)).rejects.toMatchObject({ code: "BADGE_INVALID" });
    // A server set-up fault is not "badge is not valid": it is thrown so it is logged and answered as a 500.
    vi.stubEnv("ATTENDEE_PASS_SIGNING_SECRET_PREVIOUS", "too-short");
    await expect(resolveBadgeScan("event-1", token)).rejects.toMatchObject({ code: "PASS_CONFIGURATION_INVALID" });
    vi.stubEnv("ATTENDEE_PASS_SIGNING_SECRET_PREVIOUS", "");
    mocks.findFirst.mockResolvedValue(null);
    await expect(resolveBadgeScan("event-1", token)).rejects.toMatchObject({ code: "DELEGATE_NOT_FOUND", status: 404 });
  });
});
