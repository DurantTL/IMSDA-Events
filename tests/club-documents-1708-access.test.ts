import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who can use club documents (#1708): director, deputy, registrar, reporter, another club's director, an Area Coordinator
 * and staff (with and without an act-as), through the real club access check, on the page and every route. Only sign-in,
 * directory, feature and repository lookups are mocked. Synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  currentStaffActingContext: vi.fn(),
  getCurrentAttendee: vi.fn(),
  listDirectedClubs: vi.fn(),
  accountNeedsSecondStep: vi.fn(),
  passkeysConfigured: vi.fn(),
  prisma: {
    attendeeMfaEnrollment: { findUnique: vi.fn() },
    attendeePasskey: { count: vi.fn() },
    attendeeSession: { findUnique: vi.fn() },
    organization: { findUnique: vi.fn() },
  },
  isClubFeatureEnabled: vi.fn(),
  addClubDocument: vi.fn(),
  deleteClubDocument: vi.fn(),
  clubDocumentResponse: vi.fn(),
  loadClubDocuments: vi.fn(),
  rejectCrossOriginRequest: vi.fn(),
  rateLimit: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`); }),
  notFound: vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, notFound: mocks.notFound, useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: mocks.accountNeedsSecondStep }));
vi.mock("@/modules/attendee-accounts/passkeys", () => ({ passkeysConfigured: mocks.passkeysConfigured }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ twoStepRedirectPath: vi.fn(async () => "/account/two-step") }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubDocumentsRateLimit: mocks.rateLimit }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: mocks.isClubFeatureEnabled }));
vi.mock("@/modules/club-documents/repository", async () => {
  const actual = await vi.importActual<typeof import("@/modules/club-documents/repository")>("@/modules/club-documents/repository");
  return {
    ...actual,
    addClubDocument: mocks.addClubDocument,
    deleteClubDocument: mocks.deleteClubDocument,
    clubDocumentResponse: mocks.clubDocumentResponse,
    loadClubDocuments: mocks.loadClubDocuments,
  };
});

import ClubDocumentsPage, { metadata } from "@/app/(public)/account/(portal)/clubs/[organizationId]/documents/page";
import { POST } from "@/app/api/attendee/clubs/[organizationId]/documents/route";
import { DELETE, GET } from "@/app/api/attendee/clubs/[organizationId]/documents/[documentId]/route";
import { ClubDocuments } from "@/components/club-documents";

type Role = "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
const params = { params: Promise.resolve({ organizationId: "club-1" }) };
const docParams = { params: Promise.resolve({ organizationId: "club-1", documentId: "doc-1" }) };
const url = "https://events.imsda.test/api/attendee/clubs/club-1/documents";
const origin = "https://events.imsda.test";
const pdfBytes = () => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]);

/** A real multipart upload with a stated length, as a browser sends it. */
async function upload(bytes: Uint8Array = pdfBytes(), type = "application/pdf", name = "bylaws.pdf") {
  const form = new FormData();
  form.append("file", new File([bytes as BlobPart], name, { type }));
  const encoded = new Response(form);
  const body = new Uint8Array(await encoded.arrayBuffer());
  return new Request(url, {
    method: "POST",
    headers: { origin, "content-type": encoded.headers.get("content-type") ?? "", "content-length": String(body.byteLength) },
    body,
  });
}
const plain = (method: string, path = "") => new Request(`${url}${path}`, { method, headers: { origin } });

const view = { id: "doc-1", displayName: "bylaws.pdf", contentType: "application/pdf", byteSize: 9, createdAt: new Date("2026-11-10T18:00:00.000Z") };
const list = { documents: [view], usedBytes: 9 };

function signedInAs(role: Role | null, clubId = "club-1") {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "account-1" }, via: "attendee", sessionId: "session-1" });
  mocks.listDirectedClubs.mockResolvedValue(role ? [{ organizationId: clubId, name: "Test Pathfinders", role, sponsoringChurch: null }] : []);
  mocks.accountNeedsSecondStep.mockResolvedValue("OK");
  mocks.prisma.attendeeMfaEnrollment.findUnique.mockResolvedValue({ status: "ACTIVE" });
  mocks.prisma.attendeePasskey.count.mockResolvedValue(0);
  mocks.prisma.attendeeSession.findUnique.mockResolvedValue({ secondFactorVerifiedAt: new Date() });
}

function actingAsDirector(organizationId = "club-1", extra: Record<string, unknown> = {}) {
  mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId, userId: "staff-1", staffSessionId: "s", actAsId: "act-1", ...extra });
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true, name: "Test Pathfinders", parentOrganization: null });
}

function staffNotActing() {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-12T12:00:00.000Z"));
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.passkeysConfigured.mockResolvedValue(false);
  mocks.isClubFeatureEnabled.mockResolvedValue(true);
  mocks.addClubDocument.mockResolvedValue(view);
  mocks.deleteClubDocument.mockResolvedValue(undefined);
  mocks.clubDocumentResponse.mockImplementation(async () => new Response("%PDF-1.4", { headers: { "Content-Type": "application/pdf" } }));
  mocks.loadClubDocuments.mockImplementation(async (_id: string, capabilities: { editProfile: boolean }) => (capabilities.editProfile ? list : null));
});

/** Every route, as [name, call, the mock that must stay untouched when refused]. */
const routes = [
  ["upload", async () => POST(await upload(), params), () => mocks.addClubDocument],
  ["download", async () => GET(plain("GET", "/doc-1"), docParams), () => mocks.clubDocumentResponse],
  ["delete", async () => DELETE(plain("DELETE", "/doc-1"), docParams), () => mocks.deleteClubDocument],
] as const;

describe.each(routes)("the %s route", (_name, call, repo) => {
  it.each(["DIRECTOR", "DEPUTY"] as const)("lets a club %s through, attributed to their own account", async (role) => {
    signedInAs(role);
    const response = await call();
    expect(response.status).toBeLessThan(300);
    expect(repo()).toHaveBeenCalledTimes(1);
    expect(repo().mock.calls[0]![0]).toBe("club-1");
    expect(repo().mock.calls[0]!.find((argument) => argument && typeof argument === "object" && "accountId" in argument)).toEqual({ accountId: "account-1" });
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("refuses a club %s with 403 and touches nothing", async (role) => {
    signedInAs(role);
    expect((await call()).status).toBe(403);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 404 to another club's director and to someone with no club role here", async () => {
    signedInAs("DIRECTOR", "club-2");
    expect((await call()).status).toBe(404);
    signedInAs(null);
    expect((await call()).status).toBe(404);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 401 to staff with no act-as, and to staff acting as another club's director", async () => {
    staffNotActing();
    expect((await call()).status).toBe(401);
    mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId: "club-2", userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
    expect((await call()).status).toBe(401);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 401 to staff acting as an Area Coordinator", async () => {
    mocks.currentStaffActingContext.mockResolvedValue({ role: "AREA_COORDINATOR", organizationId: null, userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect((await call()).status).toBe(401);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("lets staff acting as this club's director through, by user and act-as, and marks a Clubs Administrator", async () => {
    actingAsDirector();
    expect((await call()).status).toBeLessThan(300);
    expect(repo().mock.calls[0]).toContainEqual({ userId: "staff-1", actAsId: "act-1" });
    actingAsDirector("club-1", { viaClubsAdministrator: true });
    expect((await call()).status).toBeLessThan(300);
    expect(repo().mock.calls[1]).toContainEqual({ userId: "staff-1", actAsId: "act-1", viaClubsAdministrator: true });
  });

  it("answers 404 and touches nothing while the club has not switched documents on", async () => {
    signedInAs("DIRECTOR");
    mocks.isClubFeatureEnabled.mockResolvedValue(false);
    expect((await call()).status).toBe(404);
    expect(mocks.isClubFeatureEnabled).toHaveBeenCalledWith("club-1", "club-documents");
    expect(repo()).not.toHaveBeenCalled();
  });
});

describe.each(routes.filter(([name]) => name !== "download"))("the %s route's write rules", (_name, call, repo) => {
  it("answers 429 when rate limited, before writing", async () => {
    signedInAs("DIRECTOR");
    mocks.rateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    expect((await call()).status).toBe(429);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("refuses a cross-origin request before any check", async () => {
    mocks.rejectCrossOriginRequest.mockReturnValue(new Response(null, { status: 403 }));
    expect((await call()).status).toBe(403);
    expect(mocks.currentStaffActingContext).not.toHaveBeenCalled();
  });
});

describe("what the upload route accepts", () => {
  it("answers 411 with no stated length, 413 over the limit, and 422 with no file", async () => {
    signedInAs("DIRECTOR");
    const noLength = new Request(url, { method: "POST", headers: { origin, "content-type": "multipart/form-data; boundary=x" }, body: "x" });
    expect((await POST(noLength, params)).status).toBe(411);
    const tooBig = new Request(url, { method: "POST", headers: { origin, "content-type": "multipart/form-data; boundary=x", "content-length": String(11 * 1024 * 1024) }, body: "x" });
    expect((await POST(tooBig, params)).status).toBe(413);
    const empty = new Response(new FormData());
    const body = new Uint8Array(await empty.arrayBuffer());
    const noFile = new Request(url, { method: "POST", headers: { origin, "content-type": empty.headers.get("content-type") ?? "", "content-length": String(body.byteLength) }, body });
    expect((await POST(noFile, params)).status).toBe(422);
    expect(mocks.addClubDocument).not.toHaveBeenCalled();
  });

  it("passes the bytes, the claimed type and the name, and returns only the id and size", async () => {
    signedInAs("DIRECTOR");
    const response = await POST(await upload(), params);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ document: { id: "doc-1", byteSize: 9 } });
    const sent = mocks.addClubDocument.mock.calls[0]![1] as { bytes: Uint8Array; claimedType: string; fileName: string };
    expect(sent.claimedType).toBe("application/pdf");
    expect(sent.fileName).toBe("bylaws.pdf");
    expect(Array.from(sent.bytes)).toEqual(Array.from(pdfBytes()));
  });

  it("maps the repository's refusals to plain statuses", async () => {
    signedInAs("DIRECTOR");
    const { ClubDocumentError } = await import("@/modules/club-documents/repository");
    const cases: Array<[ConstructorParameters<typeof ClubDocumentError>[0], number]> = [
      ["FILE_TYPE_NOT_ALLOWED", 422], ["FILE_EMPTY", 422], ["FILE_REJECTED", 422], ["FILE_TOO_LARGE", 413],
      ["TOTAL_LIMIT", 409], ["COUNT_LIMIT", 409], ["SCAN_UNAVAILABLE", 503], ["DOCUMENT_NOT_FOUND", 404],
    ];
    for (const [code, status] of cases) {
      mocks.addClubDocument.mockRejectedValueOnce(new ClubDocumentError(code, "no"));
      expect((await POST(await upload(), params)).status).toBe(status);
    }
    mocks.deleteClubDocument.mockRejectedValueOnce(new ClubDocumentError("DOCUMENT_NOT_FOUND", "none"));
    expect((await DELETE(plain("DELETE", "/doc-9"), docParams)).status).toBe(404);
  });

  it("answers 404 to a download of a file the club does not have", async () => {
    signedInAs("DIRECTOR");
    mocks.clubDocumentResponse.mockResolvedValueOnce(null);
    expect((await GET(plain("GET", "/doc-9"), docParams)).status).toBe(404);
  });
});

describe("the documents page", () => {
  it("is named Club documents", () => {
    expect(metadata.title).toBe("Club documents");
  });

  it.each(["DIRECTOR", "DEPUTY"] as const)("shows the page to a club %s, with the warning and the file", async (role) => {
    signedInAs(role);
    const html = renderToStaticMarkup((await ClubDocumentsPage(params)) as ReactElement);
    expect(html).toContain("bylaws.pdf");
    expect(html).toContain("Don&#x27;t upload medical or children&#x27;s records");
    expect(html).toContain("9 bytes used of 100 MB");
    expect(html).toContain("Your documents (1)");
    expect(html).toContain("or conference staff acting as your director");
    expect(html).not.toContain("no one else in your club or at the conference");
  });

  it("shows the page to staff acting as this club's director", async () => {
    actingAsDirector();
    expect(await ClubDocumentsPage(params)).not.toBeNull();
    expect(mocks.loadClubDocuments).toHaveBeenCalledTimes(1);
  });

  it("is not found when the club has not switched documents on, and for a registrar", async () => {
    signedInAs("DIRECTOR");
    mocks.loadClubDocuments.mockResolvedValue(null);
    await expect(ClubDocumentsPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
    signedInAs("REGISTRAR");
    mocks.loadClubDocuments.mockImplementation(async (_id: string, capabilities: { editProfile: boolean }) => (capabilities.editProfile ? list : null));
    await expect(ClubDocumentsPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it.each([
    ["another club's director", () => signedInAs("DIRECTOR", "club-2")],
    ["an Area Coordinator", () => signedInAs(null)],
    ["staff who are not acting", staffNotActing],
  ])("loads nothing for %s", async (_name, arrange) => {
    arrange();
    expect(await ClubDocumentsPage(params)).toBeNull();
    expect(mocks.loadClubDocuments).not.toHaveBeenCalled();
  });
});

describe("the documents screen", () => {
  const cards = [{ id: "doc-1", displayName: "bylaws.pdf", typeLabel: "PDF", sizeLabel: "9 bytes", addedLabel: "Nov 10, 2026" }];
  const render = (props: Partial<Parameters<typeof ClubDocuments>[0]> = {}) => renderToStaticMarkup(createElement(ClubDocuments, { organizationId: "club-1", documents: cards, usageLabel: "9 bytes used of 100 MB.", full: false, ...props }));

  it("has a labelled file field limited to the allowed types, a download link and a delete button", () => {
    const html = render();
    expect(html).toMatch(/<label for="club-document-file">File<\/label>/);
    expect(html).toContain('accept="application/pdf,image/png,image/jpeg,image/webp"');
    expect(html).toContain('href="/api/attendee/clubs/club-1/documents/doc-1"');
    expect(html).toContain("Delete");
    expect(html).toContain("Don&#x27;t upload medical or children&#x27;s records");
  });

  it("links the help text to the file field, and gives the section heading and the upload button something to focus", () => {
    const html = render();
    expect(html).toMatch(/<input[^>]*id="club-document-file"[^>]*aria-describedby="club-document-file-help"/);
    expect(html).toContain('id="club-document-file-help"');
    expect(html).toMatch(/<button[^>]*id="club-document-upload"/);
    expect(html).toMatch(/<h3[^>]*id="club-documents-add-heading"[^>]*tabindex="-1"/);
  });

  it("says why an empty list is empty and what to do", () => {
    expect(render({ documents: [] })).toContain("No documents yet. Upload your first file above.");
  });

  it("replaces the form with a plain message when the club is full", () => {
    const html = render({ full: true });
    expect(html).toContain("Your club is at its limit");
    expect(html).not.toContain('id="club-document-file"');
  });
});
