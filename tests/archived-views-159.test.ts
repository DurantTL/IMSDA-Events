import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    moduleRequest: { updateMany: vi.fn(), findUnique: vi.fn() },
    calendarEntry: { findUnique: vi.fn(), update: vi.fn() },
    calendarEventMatchDismissal: { findUnique: vi.fn(), create: vi.fn() },
    event: { findUnique: vi.fn(), findFirst: vi.fn() },
  };
  return {
    ...tx,
    $transaction: vi.fn(async (run: (client: unknown) => unknown) => run(tx)),
    registrationAccessToken: { findUnique: vi.fn(), updateMany: vi.fn() },
    exhibitorLead: { findFirst: vi.fn(), updateMany: vi.fn() },
    cancellationRequest: { findMany: vi.fn() },
    registration: { findFirst: vi.fn() },
  };
});
vi.mock("server-only", () => ({}));
vi.unmock("@/modules/events/archived-read-only");
vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));

import { CancellationRequestPanel } from "@/components/cancellation-request-panel";
import { PublicLodgingAssignment } from "@/components/public-lodging-assignment";
import { PublicRegistrationFiles } from "@/components/public-registration-files";
import { PublicResponsibleAdult } from "@/components/public-responsible-adult";
import { dismissPossibleMatch, unlinkCalendarEntry } from "@/modules/calendar/event-links";
import { getRegistrantRequestView } from "@/modules/cancellation-requests/repository";
import { noRequestsView } from "@/modules/cancellation-requests/views";
import { decideModuleRequest } from "@/modules/event-modules/requests";
import {
  EVENT_ARCHIVED_READ_ONLY_MESSAGE,
  EVENT_ARCHIVED_SELF_SERVICE_MESSAGE,
} from "@/modules/events/archived-read-only";
import { updateFollowUp } from "@/modules/exhibitor-leads/account-repository";
import { saveProfile } from "@/modules/networking/account-repository";
import { peekRegistrationAccessEventId } from "@/modules/public-access/repository";

const archived = { archivedAt: new Date("2026-10-01T00:00:00Z"), isBillingContainer: false };

beforeEach(() => {
  vi.clearAllMocks();
  db.event.findUnique.mockResolvedValue(archived);
});

describe("changes refused where the record is (#159)", () => {
  it("refuses approving a module request and leaves declining alone", async () => {
    db.moduleRequest.updateMany.mockResolvedValue({ count: 1 });
    db.moduleRequest.findUnique.mockResolvedValue({ id: "q1", eventId: "e1", moduleKey: "NOT_A_KEY", event: { name: "Sample", ...archived }, requestedBy: null });
    const admin = { id: "u1", globalRole: "SYSTEM_ADMIN" as const };
    await expect(decideModuleRequest(admin, "q1", { decision: "approve" })).rejects.toMatchObject({ code: "EVENT_ARCHIVED", message: EVENT_ARCHIVED_READ_ONLY_MESSAGE });
    await expect(decideModuleRequest(admin, "q1", { decision: "decline", declineReason: "Not needed for this event." })).resolves.toEqual({ status: "DECLINED" });
  });

  it("refuses unlinking a calendar item and saying two are not the same", async () => {
    db.$queryRaw.mockResolvedValue([{ id: "c1" }]);
    db.calendarEntry.findUnique.mockResolvedValue({ id: "c1", linkedEventId: "e1", entryType: "STANDARD", repeatRule: null });
    await expect(unlinkCalendarEntry("c1", "u1")).rejects.toMatchObject({ code: "EVENT_ARCHIVED" });
    await expect(dismissPossibleMatch("c1", "e1", "u1")).rejects.toMatchObject({ code: "EVENT_ARCHIVED" });
    expect(db.calendarEntry.update).not.toHaveBeenCalled();
    expect(db.calendarEventMatchDismissal.create).not.toHaveBeenCalled();
  });

  it("refuses a networking profile save", async () => {
    db.event.findFirst.mockResolvedValue({ id: "e1", name: "Sample", endsAt: new Date("2999-01-01T00:00:00Z"), startsAt: new Date("2999-01-01T00:00:00Z"), timezone: "America/Chicago", ...archived });
    db.$queryRaw.mockResolvedValue([]);
    await expect(saveProfile({ id: "a1", verifiedEmail: "sample@example.test" }, { eventId: "e1", displayName: "Sample Person", headline: "", interests: "", church: "", confirm: true }))
      .rejects.toMatchObject({ message: EVENT_ARCHIVED_SELF_SERVICE_MESSAGE });
  });

  it("refuses an exhibitor follow-up", async () => {
    db.exhibitorLead.findFirst.mockResolvedValue({ event: archived });
    await expect(updateFollowUp({ id: "a1", verifiedEmail: "sample@example.test" }, { leadId: "l1", status: "CONTACTED", note: "" }))
      .rejects.toMatchObject({ message: EVENT_ARCHIVED_SELF_SERVICE_MESSAGE });
    expect(db.exhibitorLead.updateMany).not.toHaveBeenCalled();
  });
});

describe("reading stays possible and records nothing (#159)", () => {
  const token = "a".repeat(43);

  it("finds a private link's event without a first-use entry", async () => {
    db.registrationAccessToken.findUnique.mockResolvedValue({ purpose: "MANAGE_REGISTRATION", expiresAt: new Date("2999-01-01T00:00:00Z"), revokedAt: null, registration: { eventId: "e1" } });
    expect(await peekRegistrationAccessEventId(token)).toBe("e1");
    expect(db.registrationAccessToken.updateMany).not.toHaveBeenCalled();
  });

  it("gives no event for a revoked link", async () => {
    db.registrationAccessToken.findUnique.mockResolvedValue({ purpose: "MANAGE_REGISTRATION", expiresAt: new Date("2999-01-01T00:00:00Z"), revokedAt: new Date(), registration: { eventId: "e1" } });
    expect(await peekRegistrationAccessEventId(token)).toBeNull();
  });

  it("lists cancellation requests with nothing to send", async () => {
    db.cancellationRequest.findMany.mockResolvedValue([]);
    db.registration.findFirst.mockResolvedValue({ id: "r1", status: "CONFIRMED", groupRegistration: null, clubRegistration: null, event: { billingMode: "ATTENDEE", ...archived } });
    expect(await getRegistrantRequestView({ eventId: "e1", registrationId: "r1" }))
      .toMatchObject({ archived: true, available: false, requests: [] });
  });
});

const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

describe("archived records on the private link (#159)", () => {
  it("titles the requests without offering a new one", () => {
    const out = html(createElement(CancellationRequestPanel, { endpoint: "/x", initialView: { ...noRequestsView, archived: true } }));
    expect(out).toContain("Your cancellation requests");
    expect(out).not.toContain("Ask to cancel");
    expect(out).not.toContain("<form");
  });

  it("lists files with nothing to add or remove", () => {
    const fields = [{ entryKey: "f", fieldKey: "f", attendeeId: null, personName: null, label: "Waiver", helpText: "", canAdd: false, allowedTypes: [], maxBytes: 0, maxFiles: 3, files: [{ id: "1", fileName: "sample.pdf", byteSize: 2048 }] }];
    const out = html(createElement(PublicRegistrationFiles, { token: "t", initialFields: fields, readOnly: true }));
    expect(out).toContain("sample.pdf");
    expect(out).not.toContain("Remove");
    expect(out).not.toContain("<input");
  });

  it("shows the responsible adult with no save button", () => {
    const view = { minors: [{ attendeeId: "m", name: "Sample Child", choice: null, lockedByStaff: false, lockReason: null }], adults: [{ attendeeId: "g", name: "Sample Adult", isAccountHolder: true }] };
    const out = html(createElement(PublicResponsibleAdult, { token: "t", view, archived: true }));
    expect(out).toContain("This event is archived");
    expect(out).not.toContain("Save responsible adult");
    expect(out).not.toContain("verifies every change");
  });

  const assignments = { published: false, stays: [], instructions: null };
  const entry = { category: "DORM", partySize: 2, roomCount: 1, lapsed: false, offerExpiresAt: null };

  it.each([["JOINED", "were on the lodging waitlist"], ["OFFERED", "can&#x27;t be answered here"]])("says where a %s waitlist entry stands", (status, expected) => {
    const out = html(createElement(PublicLodgingAssignment, {
      token: "t", lodging: null, readOnly: true, initialAssignments: assignments as never,
      initialWaitlist: { enabled: true, entry: { ...entry, status } } as never,
    }));
    expect(out).toContain(expected);
    expect(out).not.toContain("will contact you");
  });
});
