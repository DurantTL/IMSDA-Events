import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  prisma: {} as Record<string, unknown>,
  audit: vi.fn(),
  getCurrentSession: vi.fn(),
  findActiveMembership: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ usePathname: () => "/information-forms/responses", useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => state.prisma }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: state.audit }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: state.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: state.findActiveMembership }));

import { PATCH as ADMIN_REVIEW } from "@/app/api/admin/information-forms/[formId]/responses/[responseId]/review/route";
import { PATCH as EVENT_REVIEW } from "@/app/api/events/[eventId]/information-forms/[formId]/responses/[responseId]/review/route";
import { InformationFormResponsesView, type ResponseRowView } from "@/components/information-form-responses-view";
import { newResponsesWhere, normalizeResponseNote, parseResponseFilters, responsesHref, RESPONSE_NOTE_MAX_LENGTH } from "@/modules/information-forms/response-filters";
import { resolveResponseSelection } from "@/modules/information-forms/responses";
import { countNewResponses, recordResponsesViewed, updateInformationFormResponseReview } from "@/modules/information-forms/response-review";

const target = { scope: "EVENT", eventId: "event-1" } as const;
const now = new Date("2026-11-01T15:00:00.000Z");
const fn = () => vi.fn();

function setup(review: { handledAt: Date | null; note: string } | null = null, responseFound = true) {
  const mocks = {
    form: fn().mockResolvedValue({ id: "form-1", name: "Survey", slug: "survey" }),
    response: fn().mockResolvedValue(responseFound ? { id: "response-1", review } : null),
    upsert: fn().mockResolvedValue({}),
    viewFind: fn().mockResolvedValue([]),
    viewUpsert: fn().mockResolvedValue({}),
    count: fn().mockResolvedValue(0),
  };
  state.prisma = {
    informationForm: { findFirst: mocks.form },
    informationFormResponse: { findFirst: mocks.response, count: mocks.count },
    informationFormResponseReview: { upsert: mocks.upsert },
    informationFormResponseView: { findMany: mocks.viewFind, upsert: mocks.viewUpsert },
  };
  return mocks;
}

beforeEach(() => {
  vi.clearAllMocks();
  setup();
});

describe("handled tick and note (#2242)", () => {
  it("ticks a response, keeping who and when, and audits ids only", async () => {
    const mocks = setup();
    await updateInformationFormResponseReview(target, "form-1", "response-1", "staff-1", { handled: true }, now);
    expect(mocks.upsert).toHaveBeenCalledWith({
      where: { responseId: "response-1" },
      create: { responseId: "response-1", handledAt: now, handledByUserId: "staff-1" },
      update: { handledAt: now, handledByUserId: "staff-1" },
    });
    const entry = state.audit.mock.calls[0]![0];
    expect(entry).toMatchObject({ action: "INFORMATION_FORM_RESPONSE_REVIEWED", entityId: "response-1", eventId: "event-1", metadata: { handled: true } });
  });

  it("keeps the first person's tick when it is ticked again, and unticks on request", async () => {
    const first = new Date("2026-10-01T10:00:00.000Z");
    const again = setup({ handledAt: first, note: "" });
    expect(await updateInformationFormResponseReview(target, "form-1", "response-1", "staff-2", { handled: true }, now)).toEqual({ changed: false });
    expect(again.upsert).not.toHaveBeenCalled();
    const untick = setup({ handledAt: first, note: "" });
    await updateInformationFormResponseReview(target, "form-1", "response-1", "staff-2", { handled: false }, now);
    expect(untick.upsert.mock.calls[0]![0].update).toEqual({ handledAt: null, handledByUserId: null });
  });

  it("stores a trimmed note with who and when, and never writes it to the audit log", async () => {
    const mocks = setup();
    await updateInformationFormResponseReview(target, "form-1", "response-1", "staff-1", { note: "  Called back <b>Sample</b>  " }, now);
    expect(mocks.upsert.mock.calls[0]![0].update).toEqual({ note: "Called back <b>Sample</b>", noteUpdatedAt: now, noteUpdatedByUserId: "staff-1" });
    expect(JSON.stringify(state.audit.mock.calls)).not.toContain("Called back");
    expect(state.audit.mock.calls[0]![0].metadata).toMatchObject({ noteChanged: true, noteCleared: false });
  });

  it("allows a note of exactly the limit and refuses one longer", async () => {
    const mocks = setup();
    await updateInformationFormResponseReview(target, "form-1", "response-1", "staff-1", { note: "a".repeat(RESPONSE_NOTE_MAX_LENGTH) }, now);
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    await expect(updateInformationFormResponseReview(target, "form-1", "response-1", "staff-1", { note: "a".repeat(RESPONSE_NOTE_MAX_LENGTH + 1) }, now)).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(updateInformationFormResponseReview(target, "form-1", "response-1", "staff-1", { note: "a".repeat(5000) }, now)).rejects.toThrow();
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
  });

  it("refuses an empty or unknown body and a response of another form", async () => {
    await expect(updateInformationFormResponseReview(target, "form-1", "response-1", "staff-1", {}, now)).rejects.toThrow();
    await expect(updateInformationFormResponseReview(target, "form-1", "response-1", "staff-1", { handled: true, extra: 1 }, now)).rejects.toThrow();
    const missing = setup(null, false);
    await expect(updateInformationFormResponseReview(target, "form-1", "response-9", "staff-1", { handled: true }, now)).rejects.toMatchObject({ code: "RESPONSE_NOT_FOUND" });
    expect(missing.upsert).not.toHaveBeenCalled();
    expect(missing.response).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "response-9", formId: "form-1" } }));
  });

  it("strips control characters and makes line breaks plain", () => {
    expect(normalizeResponseNote("a\r\nb\u0000c\u0007")).toBe("a\nbc");
  });
});

describe("who may tick and note (#2242)", () => {
  const request = (body: unknown) => new Request("https://events.example.test/api", { method: "PATCH", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  const eventContext = { params: Promise.resolve({ eventId: "event-1", formId: "form-1", responseId: "response-1" }) };
  const adminContext = { params: Promise.resolve({ formId: "form-1", responseId: "response-1" }) };

  it("refuses a signed-out visitor, event staff without MANAGE_FORMS, and event staff on the general route", async () => {
    const mocks = setup();
    state.getCurrentSession.mockResolvedValue({ user: null });
    expect((await EVENT_REVIEW(request({ handled: true }), eventContext)).status).toBeGreaterThanOrEqual(401);
    state.getCurrentSession.mockResolvedValue({ user: { id: "staff-1", email: "s@example.test", displayName: "Staff", globalRole: null } });
    state.findActiveMembership.mockResolvedValue({ eventId: "event-1", userId: "staff-1", role: "READ_ONLY_STAFF", status: "ACTIVE", permissions: [] });
    expect((await EVENT_REVIEW(request({ handled: true }), eventContext)).status).toBe(403);
    state.findActiveMembership.mockResolvedValue({ eventId: "event-1", userId: "staff-1", role: "REGISTRATION_MANAGER", status: "ACTIVE", permissions: [] });
    expect((await ADMIN_REVIEW(request({ note: "x" }), adminContext)).status).toBe(403);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.response).not.toHaveBeenCalled();
  });

  it("lets a system administrator write, and answers a too-long note as 400", async () => {
    const mocks = setup();
    state.getCurrentSession.mockResolvedValue({ user: { id: "admin-1", email: "a@example.test", displayName: "Admin", globalRole: "SYSTEM_ADMIN" } });
    (mocks.response as ReturnType<typeof vi.fn>).mockResolvedValue({ id: "response-1", review: null, versionId: "v1", answers: {}, attendeeAccountId: null, submittedAt: now, version: { versionNumber: 1, definition: {} } });
    const long = await ADMIN_REVIEW(request({ note: "x".repeat(RESPONSE_NOTE_MAX_LENGTH + 1) }), adminContext);
    expect(long.status).toBe(400);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});

describe("new since last viewed (#2242)", () => {
  it("counts everything for a form never opened, and only later responses after a visit", async () => {
    expect(newResponsesWhere("form-1", null)).toEqual({ formId: "form-1" });
    const viewed = new Date("2026-10-30T12:00:00.000Z");
    expect(newResponsesWhere("form-1", viewed)).toEqual({ formId: "form-1", submittedAt: { gt: viewed } });
    const mocks = setup();
    mocks.viewFind.mockResolvedValue([{ formId: "form-2", lastViewedAt: viewed }]);
    mocks.count.mockImplementation(async ({ where }: { where: { formId: string; submittedAt?: unknown } }) => (where.submittedAt ? 3 : 7));
    const counts = await countNewResponses("staff-1", ["form-1", "form-2"]);
    expect(counts.get("form-1")).toBe(7);
    expect(counts.get("form-2")).toBe(3);
    // Only this person's own visits are read.
    expect(mocks.viewFind).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "staff-1", formId: { in: ["form-1", "form-2"] } } }));
    expect(await countNewResponses("staff-1", [])).toEqual(new Map());
  });

  it("records the visit per form and person", async () => {
    const mocks = setup();
    await recordResponsesViewed("form-1", "staff-1", now);
    expect(mocks.viewUpsert).toHaveBeenCalledWith({ where: { formId_userId: { formId: "form-1", userId: "staff-1" } }, create: { formId: "form-1", userId: "staff-1", lastViewedAt: now }, update: { lastViewedAt: now } });
  });
});

describe("handled filter (#2242)", () => {
  it("reads all / not handled / handled from the address and puts it back", () => {
    expect(parseResponseFilters({ handled: "open" }).handled).toBe("open");
    expect(parseResponseFilters({ handled: "done" }).handled).toBe("done");
    expect(parseResponseFilters({ handled: "bogus" })).toEqual({ q: "", from: "", to: "" });
    expect(responsesHref("/x", parseResponseFilters({ handled: "done" }))).toBe("/x?handled=done");
  });

  it("selects by the tick, treating a response with no review as not handled", async () => {
    const open = await resolveResponseSelection("form-1", { q: "", from: "", to: "", handled: "open" });
    expect(open.where).toMatchObject({ formId: "form-1", OR: [{ review: { is: null } }, { review: { is: { handledAt: null } } }] });
    const done = await resolveResponseSelection("form-1", { q: "", from: "", to: "", handled: "done" });
    expect(done.where).toMatchObject({ review: { is: { handledAt: { not: null } } } });
    expect((await resolveResponseSelection("form-1", { q: "", from: "", to: "" })).where).toEqual({ formId: "form-1" });
  });
});

describe("the page (#2242)", () => {
  const review = { handled: true, handledAt: now, handledByName: "Sample Staff", note: "<script>alert(1)</script>", noteUpdatedAt: now, noteUpdatedByName: "Sample Staff" };
  const row: ResponseRowView = { id: "r1", versionNumber: 1, submittedAt: now, signedIn: false, review, answers: [{ key: "q", label: "Question", type: "TEXT", value: "Synthetic answer" }] };
  const render = (extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(InformationFormResponsesView, {
    views: [{ key: "responses", label: "Responses", href: "/r", current: true }], formName: "Survey", total: 1, rows: [row], selected: row, exportHref: "/x", rowHref: (id: string) => `/r?response=${id}`, closeHref: "/r", nextHref: null, ...extra,
  } as Parameters<typeof InformationFormResponsesView>[0]));

  it("escapes the note, shows who and when, and offers the handled filter and the new count", () => {
    const html = render({ reviewHref: (id: string) => `/api/review/${id}`, newSinceLastViewed: 4, formAction: "/r", allTotal: 1 });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Handled by Sample Staff on");
    expect(html).toContain("Note last edited by Sample Staff on");
    expect(html).toContain("4 new since you last viewed");
    expect(html).toContain("Not handled</option>");
    expect(html).toContain('maxLength="500"');
  });

  it("shows neither the controls nor a count when the page does not pass them", () => {
    const html = render();
    expect(html).not.toContain("Staff follow-up");
    expect(html).not.toContain("since you last viewed");
  });
});
