import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who may issue, print and withdraw club award certificates, and what the pages show (#2052). The roles come from a
 * table of synthetic users; the database is mocked. Synthetic data only.
 */

type User = { id: string; globalRole: "SYSTEM_ADMIN" | null };
const users: Record<string, User> = {
  admin: { id: "u-admin", globalRole: "SYSTEM_ADMIN" },
  clubsAdmin: { id: "u-clubs", globalRole: null },
  director: { id: "u-director", globalRole: null },
  deputy: { id: "u-deputy", globalRole: null },
  coordinator: { id: "u-coordinator", globalRole: null },
  staff: { id: "u-staff", globalRole: null },
};

const mocks = vi.hoisted(() => ({
  session: { user: null as { id: string; globalRole: "SYSTEM_ADMIN" | null } | null, sessionId: "s-1" },
  prisma: {
    organization: { findMany: vi.fn() },
    clubCertificate: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), count: vi.fn(), updateMany: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn() },
  },
  writeAuditLog: vi.fn(),
  rejectCrossOriginRequest: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`); }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/system-admin/platform-settings", () => ({ getPlatformSettings: async () => ({ organizationName: "Test Conference of Adventists" }) }));
vi.mock("@/modules/access/login-redirect", () => ({ staffLoginRedirectPath: async () => "/login?next=/admin/clubs/awards" }));
vi.mock("@/components/admin-page-header", () => ({ AdminPageHeader: () => null }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => mocks.session }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/access/admin-roles", () => ({
  isActiveClubsAdministrator: async (id: string) => id === "u-clubs",
  hasClubsAdministration: async (user: User) => user.globalRole === "SYSTEM_ADMIN" || user.id === "u-clubs",
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/modules/club-certificates/qr", () => ({
  certificateQr: () => ({ size: 1, path: "M0 0h1v1h-1z" }),
  certificateVerifyHost: () => "events.imsda.test",
  certificateVerifyUrl: (code: string) => `https://events.imsda.test/verify/${code}`,
}));

import ClubAwardsPage from "@/app/(workspace)/admin/clubs/awards/page";
import ClubAwardPrintPage from "@/app/(workspace)/admin/clubs/awards/print/page";
import VerifyResultPage from "@/app/(public)/verify/[code]/page";
import { POST } from "@/app/api/admin/club-award-certificates/[certificateId]/void/route";
import { loadClubAwardSheets, voidClubAwardCertificate } from "@/modules/club-certificates/club-award-repository";
import { voidClubCertificate } from "@/modules/club-certificates/repository";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

const signIn = (who: keyof typeof users | null) => { mocks.session.user = who ? users[who]! : null; };
const input = { awardName: "Best Drill Team", awardDate: "2026-11-14", clubIds: ["club-1", "club-2", "church-9"] };
const uniqueError = () => new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });
const allowed = ["admin", "clubsAdmin"] as const;
const refused = ["director", "deputy", "coordinator", "staff"] as const;

beforeEach(() => {
  vi.clearAllMocks();
  signIn(null);
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.prisma.organization.findMany.mockResolvedValue([{ id: "club-1", name: "Test Pathfinders", city: "Ames" }, { id: "club-2", name: "Sample Adventurers", city: null }]);
  mocks.prisma.clubCertificate.findMany.mockResolvedValue([]);
  mocks.prisma.clubCertificate.findUnique.mockResolvedValue(null);
  mocks.prisma.clubCertificate.count.mockResolvedValue(0);
  mocks.prisma.clubCertificate.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  let made = 0;
  mocks.prisma.clubCertificate.create.mockImplementation(async ({ data }: { data: { code: string } }) => ({ id: `cert-${++made}`, code: data.code }));
});

describe("the page and the print page", () => {
  it.each(allowed)("opens for %s", async (who) => {
    signIn(who);
    const html = renderToStaticMarkup((await ClubAwardsPage()) as ReactElement);
    expect(html).toContain("Club award certificates");
    expect(html).toContain("Test Pathfinders");
    expect(html).toContain("Sample Adventurers");
    expect(html).toContain('action="/admin/clubs/awards/print"');
    expect(html).toContain("issued in the conference&#x27;s name");
    expect(html).toMatch(/novalidate/i);
  });

  it.each(refused)("sends %s to no access, on the page and the print page", async (who) => {
    signIn(who);
    await expect(ClubAwardsPage()).rejects.toThrow("REDIRECT /no-access");
    await expect(ClubAwardPrintPage({ searchParams: Promise.resolve({ award: "A", date: "2026-11-14", club: "club-1" }) })).rejects.toThrow("REDIRECT /no-access");
    await expect(ClubAwardPrintPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("REDIRECT /no-access");
    expect(mocks.prisma.clubCertificate.create).not.toHaveBeenCalled();
  });

  it("sends a signed-out visitor to sign in, on both pages", async () => {
    await expect(ClubAwardsPage()).rejects.toThrow("REDIRECT /login");
    await expect(ClubAwardPrintPage({ searchParams: Promise.resolve({ award: "A", date: "2026-11-14", club: "club-1" }) })).rejects.toThrow("REDIRECT /login");
    expect(mocks.prisma.clubCertificate.create).not.toHaveBeenCalled();
  });

  it("prints a certificate of recognition per active club, and drops anything that is not one", async () => {
    signIn("clubsAdmin");
    mocks.prisma.organization.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.includes("club-1") ? [{ id: "club-1", name: "Test Pathfinders" }] : []);
    const html = renderToStaticMarkup((await ClubAwardPrintPage({ searchParams: Promise.resolve({ award: "Best Drill Team", date: "2026-11-14", club: ["club-1", "church-9"] }) })) as ReactElement);
    expect(html).toContain("Certificate of recognition");
    expect(html).toContain("presented to");
    expect(html).toContain("Test Pathfinders");
    expect(html).toContain("Best Drill Team");
    expect(html).toContain("November 14, 2026");
    expect(html).toContain("Test Conference of Adventists");
    expect(html).toContain("Conference Youth Director");
    expect(html).toContain("Verification number");
    expect(html).toContain("1 certificate, one per page");
    expect(mocks.prisma.clubCertificate.create).toHaveBeenCalledTimes(1);
  });

  it("offers the sheet layouts and keeps the award in their links", async () => {
    signIn("admin");
    const html = renderToStaticMarkup((await ClubAwardPrintPage({ searchParams: Promise.resolve({ award: "Best Drill Team", date: "2026-11-14", club: ["club-1", "club-2"], layout: "2" }) })) as ReactElement);
    expect(html).toContain("One per page");
    expect(html).toContain("Two per sheet");
    expect(html).toContain("Four per sheet");
    expect(html).toContain("2 certificates on 1 sheet");
    expect(html).toMatch(/href="\/admin\/clubs\/awards\/print\?award=Best\+Drill\+Team&amp;date=2026-11-14&amp;club=club-1&amp;club=club-2&amp;layout=4"/);
  });

  it("prints each club's own logo by default, and the chosen logo on all of them", async () => {
    signIn("admin");
    mocks.prisma.organization.findMany.mockResolvedValue([{ id: "club-1", name: "Test Pathfinders", clubKind: "PATHFINDER" }, { id: "club-2", name: "Sample Adventurers", clubKind: "ADVENTURER" }]);
    const base = { award: "Best Drill Team", date: "2026-11-14", club: ["club-1", "club-2"] };
    const own = decodeURIComponent(renderToStaticMarkup((await ClubAwardPrintPage({ searchParams: Promise.resolve({ ...base, layout: "2" }) })) as ReactElement));
    expect(own).toContain("/club-logos/pathfinder.png");
    expect(own).toContain("/club-logos/adventurer.png");
    expect(own).toContain("Each club&#x27;s own");
    expect(own).toMatch(/aria-current="true"[^>]*>Each club/);
    const chosen = renderToStaticMarkup((await ClubAwardPrintPage({ searchParams: Promise.resolve({ ...base, layout: "2", logo: "tlt" }) })) as ReactElement);
    const text = decodeURIComponent(chosen);
    expect(text).toContain("/club-logos/tlt.png");
    expect(text).not.toContain("/club-logos/pathfinder.png");
    expect(text).not.toContain("/club-logos/adventurer.png");
    expect(chosen).toMatch(/href="\/admin\/clubs\/awards\/print\?award=Best\+Drill\+Team&amp;date=2026-11-14&amp;club=club-1&amp;club=club-2&amp;layout=4&amp;logo=tlt"/);
    expect(chosen).toMatch(/href="\/admin\/clubs\/awards\/print\?award=Best\+Drill\+Team&amp;date=2026-11-14&amp;club=club-1&amp;club=club-2&amp;layout=2&amp;logo=adventurer"/);
    expect(chosen).toMatch(/href="\/admin\/clubs\/awards\/print\?award=Best\+Drill\+Team&amp;date=2026-11-14&amp;club=club-1&amp;club=club-2&amp;layout=2"[^>]*>Each club/);
  });

  it("explains a bad query to staff who may print, without recording anything", async () => {
    signIn("admin");
    const html = renderToStaticMarkup((await ClubAwardPrintPage({ searchParams: Promise.resolve({ award: "Line\nBreak", date: "2026-11-14", club: "club-1" }) })) as ReactElement);
    expect(html).toContain("Enter an award name");
    expect(mocks.prisma.clubCertificate.create).not.toHaveBeenCalled();
  });
});

describe("the public check page", () => {
  const render = async () => renderToStaticMarkup((await VerifyResultPage({ params: Promise.resolve({ code: "ABCD2345" }) })) as ReactElement);
  const row = { kind: "CLUB_AWARD", title: "Best Drill Team", completedOn: "2026-11-14", clubName: "Test Pathfinders", voidedAt: null };
  it("says the conference issued a genuine award", async () => {
    mocks.prisma.clubCertificate.findUnique.mockResolvedValue(row);
    const html = await render();
    expect(html).toContain("issued by the conference");
    expect(html).toContain("Club award:");
    expect(html).toContain("Awarded:");
  });
  it("says the conference withdrew a withdrawn award", async () => {
    mocks.prisma.clubCertificate.findUnique.mockResolvedValue({ ...row, voidedAt: new Date("2026-11-20T00:00:00Z") });
    const html = await render();
    expect(html).toContain("The conference withdrew this certificate, so it is no longer valid.");
    expect(html).not.toContain("Test Pathfinders");
  });
  it("keeps the club wording for a club's own withdrawn certificate", async () => {
    mocks.prisma.clubCertificate.findUnique.mockResolvedValue({ ...row, kind: "HONOR", voidedAt: new Date("2026-11-20T00:00:00Z") });
    expect(await render()).toContain("The club withdrew this certificate");
  });
});

describe("recording", () => {
  it("records one certificate per club with no person, by the staff user, and audits ids only", async () => {
    const result = await loadClubAwardSheets(users.clubsAdmin, input);
    expect(result?.sheets.map((sheet) => sheet.organizationId)).toEqual(["club-1", "club-2"]);
    const created = mocks.prisma.clubCertificate.create.mock.calls.map((call) => call[0].data);
    expect(created[0]).toMatchObject({ organizationId: "club-1", personId: null, kind: "CLUB_AWARD", refId: "best drill team", title: "Best Drill Team", completedOn: "2026-11-14", clubName: "Test Pathfinders", issuedByUserId: "u-clubs", activeKey: "club-1||CLUB_AWARD|best drill team|2026-11-14" });
    expect(created[0].code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    const entry = mocks.writeAuditLog.mock.calls[0]![0];
    expect(entry).toMatchObject({ action: "CLUB_AWARD_CERTIFICATES_ISSUED", actorUserId: "u-clubs", metadata: { count: 2, certificateIds: ["cert-1", "cert-2"] } });
  });

  it("reuses the number for the same club, award and date, and prints what is recorded, not what was just typed", async () => {
    mocks.prisma.clubCertificate.findMany.mockResolvedValue([{ activeKey: "club-1||CLUB_AWARD|best drill team|2026-11-14", code: "ABCD2345", title: "Best Drill Team", clubName: "Old Club Name" }]);
    const result = await loadClubAwardSheets(users.admin, { ...input, awardName: "BEST  drill team", clubIds: ["club-1"] });
    expect(result?.sheets).toEqual([{ organizationId: "club-1", clubName: "Old Club Name", clubKind: null, awardName: "Best Drill Team", code: "ABCD2345" }]);
    expect(mocks.prisma.clubCertificate.create).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("uses the winner's number when two prints race, and draws another when a number collides", async () => {
    mocks.prisma.clubCertificate.create.mockRejectedValueOnce(uniqueError());
    mocks.prisma.clubCertificate.findUnique.mockResolvedValueOnce({ code: "WXYZ6789", title: "Best Drill Team", clubName: "Test Pathfinders" });
    const raced = await loadClubAwardSheets(users.admin, { ...input, clubIds: ["club-1"] });
    expect(raced?.sheets[0]?.code).toBe("WXYZ6789");
    mocks.prisma.clubCertificate.create.mockRejectedValueOnce(uniqueError());
    const collided = await loadClubAwardSheets(users.admin, { ...input, clubIds: ["club-1"] });
    expect(collided?.sheets).toHaveLength(1);
    expect(mocks.prisma.clubCertificate.create).toHaveBeenCalledTimes(3);
  });

  it.each(refused)("records nothing for %s", async (who) => {
    expect(await loadClubAwardSheets(users[who], input)).toBeNull();
    expect(mocks.prisma.clubCertificate.create).not.toHaveBeenCalled();
  });
});

describe("withdrawing", () => {
  const post = () => new Request("https://events.imsda.test/api/admin/club-award-certificates/cert-1/void", { method: "POST", headers: { origin: "https://events.imsda.test" } });
  const params = { params: Promise.resolve({ certificateId: "cert-1" }) };

  it.each(allowed)("lets %s withdraw a valid club award, keeping the row and freeing the key", async (who) => {
    signIn(who);
    const response = await POST(post(), params);
    expect(response.status).toBe(200);
    const call = mocks.prisma.clubCertificate.updateMany.mock.calls[0]![0];
    expect(call.where).toEqual({ id: "cert-1", kind: "CLUB_AWARD", voidedAt: null });
    expect(call.data).toMatchObject({ activeKey: null, voidedByUserId: users[who]!.id });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_AWARD_CERTIFICATE_VOIDED", entityId: "cert-1", actorUserId: users[who]!.id });
  });

  it.each(refused)("refuses %s", async (who) => {
    signIn(who);
    const response = await POST(post(), params);
    expect(response.status).toBe(403);
    expect(mocks.prisma.clubCertificate.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a signed-out request, and says not found for an id that is not a valid club award", async () => {
    expect((await POST(post(), params)).status).toBeGreaterThanOrEqual(401);
    signIn("admin");
    mocks.prisma.clubCertificate.updateMany.mockResolvedValue({ count: 0 });
    expect((await POST(post(), params)).status).toBe(404);
    expect(await voidClubAwardCertificate(null, "cert-1")).toBe(false);
  });

  it("keeps a club's own void from reaching a club award", async () => {
    await voidClubCertificate("club-1", "cert-1", clubCapabilities("DIRECTOR"), { accountId: "a-1" });
    // The club feature check runs first against the mocked database; either way the where clause must exclude awards.
    for (const call of mocks.prisma.clubCertificate.updateMany.mock.calls) expect(call[0].where.kind).toEqual({ in: ["HONOR", "CLASS"] });
  });
});
