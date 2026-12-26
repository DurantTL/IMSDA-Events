import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/modules/communications/effective-delivery", async () => (await import("./support/effective-delivery-double")).effectiveDeliveryDouble);

const mocks = vi.hoisted(() => ({
  getPrisma: vi.fn(),
  session: vi.fn(),
  membership: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.session }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.membership }));
vi.mock("@/integrations/email/resend", () => ({ getResendEmailAvailability: () => ({ deliveryConfigured: false, webhookConfigured: false }) }));
vi.mock("@/modules/communications/email-delivery", () => ({
  ExternalEmailDeliveryError: class extends Error {},
  processExternalEmailQueue: vi.fn(),
}));

import { resendHistoryFacts, sendAgainRefusal, TIMELINE_SEND_AGAIN_TEMPLATE_KEYS } from "@/modules/communications/timeline-resend-rules";
import { findTimelineLinks } from "@/modules/communications/timeline-links";
import { loadRegistrationTimeline } from "@/modules/communications/timeline-repository";
import { resendTimelineMessage } from "@/modules/communications/timeline-resend";
import { POST } from "@/app/api/events/[eventId]/registrations/[registrationId]/communications/[messageId]/resend/route";

const eligible = {
  templateKey: "REGISTRATION_UPDATED",
  recipientKind: "REGISTRANT",
  recipientEmail: "sam@example.test",
  currentContactEmail: "sam@example.test",
  status: "FAILED",
  providerDeliveryStatus: null,
  metadata: null,
  hasResend: false,
  registrationStatus: "CONFIRMED",
  hasLaterSameType: false,
};

function message(overrides: Record<string, unknown> = {}) {
  return {
    ...eligible,
    id: "msg_1",
    eventId: "evt_1",
    registrationId: "reg_1",
    templateVersionId: "ver_1",
    recipientName: "Sam Rivera",
    senderNameSnapshot: "IMSDA Events",
    senderEmailSnapshot: "events@example.test",
    replyToEmailSnapshot: null,
    subjectSnapshot: "Your registration changed",
    bodyTextSnapshot: "Changed.",
    bodyHtmlSnapshot: null,
    preheaderSnapshot: null,
    attachmentId: null,
    attemptCount: 1,
    retryOfMessageId: null,
    capturedAt: null,
    sentAt: null,
    deliveredAt: null,
    failedAt: new Date("2026-06-01T00:05:00.000Z"),
    lastError: "Provider error.",
    createdAt: new Date("2026-06-01T00:00:00.000Z"),
    templateVersion: null,
    retries: [] as { id: string }[],
    scheduledEmailRecipient: null,
    invoiceRecipients: [],
    ...overrides,
  };
}

function fixture(source = message(), options: { contact?: string; suppressed?: boolean; child?: boolean; later?: boolean; history?: Record<string, unknown>[]; status?: string; deliveryMode?: string } = {}) {
  const settings = { deliveryMode: options.deliveryMode ?? "LOCAL_CAPTURE", senderName: "IMSDA Events", senderEmail: "events@example.test", replyToEmail: null, internalNotificationEmails: [] };
  const create = vi.fn(async () => ({ id: "msg_copy", status: "PENDING" }));
  const update = vi.fn();
  const auditCreate = vi.fn().mockResolvedValue({});
  const client = {
    platformSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    eventMessageSettings: {
      upsert: vi.fn().mockResolvedValue({}),
      findUnique: vi.fn().mockResolvedValue(settings),
      findUniqueOrThrow: vi.fn().mockResolvedValue(settings),
    },
    eventMessageTemplate: { upsert: vi.fn().mockResolvedValue({ id: "tpl", versions: [{ id: "v" }] }) },
    messageTemplateVersion: { create: vi.fn() },
    messageOutboxFile: { findMany: vi.fn().mockResolvedValue([]), createMany: vi.fn() },
    messageTemplateVersionFile: { findMany: vi.fn().mockResolvedValue([]) },
    messageFile: { findMany: vi.fn().mockResolvedValue([]) },
    emailAddressSuppression: {
      findFirst: vi.fn().mockResolvedValue(options.suppressed ? { id: "sup", reason: "HARD_BOUNCE" } : null),
      findUnique: vi.fn().mockResolvedValue(options.suppressed ? { id: "sup", reason: "HARD_BOUNCE", releasedAt: null } : null),
    },
    registration: {
      findFirst: vi.fn().mockResolvedValue({ id: "reg_1", status: options.status ?? "CONFIRMED", contactSnapshot: { email: options.contact ?? "sam@example.test" }, accountHolderPerson: { normalizedEmail: null } }),
    },
    messageOutbox: {
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi.fn(async (args: { where: { id?: string; retryOfMessageId?: string } }) => (
        args.where.retryOfMessageId ? (options.child ? { id: "msg_child" } : null) : source
      )),
      findMany: vi.fn().mockResolvedValue([
        source,
        ...(options.later ? [message({ id: "msg_later", status: "SENT", createdAt: new Date("2026-06-02T00:00:00.000Z") })] : []),
        ...(options.history ?? []),
      ]),
      create,
      update,
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    auditLog: { create: auditCreate },
  };
  mocks.getPrisma.mockReturnValue({ ...client, $transaction: vi.fn(async (run: (tx: typeof client) => unknown) => run(client)) });
  return { client, create, update, auditCreate };
}

const input = { eventId: "evt_1", registrationId: "reg_1", messageId: "msg_1", clientRequestId: "0a01f2cb-efaa-48da-9059-9d7b4510488a", actorUserId: "usr_1" };

beforeEach(() => vi.clearAllMocks());

describe("which timeline emails may be sent again (#179)", () => {
  it("allows a failed informational email to the current contact", () => {
    expect(sendAgainRefusal(eligible)).toBeNull();
  });

  it("never allows links, sign-in, health, invoice, reminder or confirmation types", () => {
    for (const key of [
      "REGISTRATION_ACCESS_RECOVERY", "HEALTH_RECORD_LINK", "ACCOUNT_ACTIVATION", "ACCOUNT_PASSWORD_RESET", "ATTENDEE_SIGN_IN_CODE",
      "CLUB_INVITE", "CLUB_FORM_LINK", "VISITING_CLUB_INVITE", "STAFF_REGISTRATION_DRAFT_LINK", "CLUB_CHARGE_LINK", "INVOICE_DELIVERY",
      "BALANCE_REMINDER", "LODGING_ASSIGNMENT_NOTICE", "REGISTRATION_TRANSFERRED_PRIOR_CONTACT", "REGISTRATION_CONFIRMATION_PAID",
    ]) {
      expect(TIMELINE_SEND_AGAIN_TEMPLATE_KEYS.has(key), key).toBe(false);
      expect(sendAgainRefusal({ ...eligible, templateKey: key }), key).not.toBeNull();
    }
  });

  it("refuses anything sent, suppressed, already copied, scheduled, to staff, or to a former contact", () => {
    for (const change of [
      { status: "SENT" }, { status: "SUPPRESSED" }, { status: "CAPTURED" }, { providerDeliveryStatus: "BOUNCED" }, { providerDeliveryStatus: "COMPLAINED" },
      { hasResend: true }, { metadata: { scheduledEmailBatchId: "batch_1" } }, { recipientKind: "INTERNAL" }, { currentContactEmail: "new@example.test" },
    ]) {
      expect(sendAgainRefusal({ ...eligible, ...change }), JSON.stringify(change)).not.toBeNull();
    }
  });
});

describe("out-of-date emails (#179)", () => {
  it("matches messages about a status to the registration's status now", () => {
    const allowed = (templateKey: string, registrationStatus: string) => sendAgainRefusal({ ...eligible, templateKey, registrationStatus }) === null;
    expect(allowed("REGISTRATION_CANCELLED", "CANCELLED")).toBe(true);
    expect(allowed("REGISTRATION_CANCELLED", "CONFIRMED")).toBe(false);
    for (const key of ["WAITLIST_PROMOTED", "REGISTRATION_REACTIVATED", "REGISTRATION_UPDATED"]) {
      expect(allowed(key, "CONFIRMED"), key).toBe(true);
      expect(allowed(key, "CANCELLED"), key).toBe(false);
      expect(allowed(key, "WAITLISTED"), key).toBe(key === "REGISTRATION_UPDATED");
    }
    expect(allowed("WAITLIST_JOINED", "WAITLISTED")).toBe(true);
    expect(allowed("WAITLIST_JOINED", "CONFIRMED")).toBe(false);
    for (const key of ["PAYMENT_RECEIPT", "MERCHANDISE_RECEIPT", "REFUND_NOTICE"]) expect(allowed(key, "CANCELLED"), key).toBe(true);
    for (const key of ["REGISTRATION_UPDATED", "CANCELLATION_REQUEST_UPDATED", "WAITLIST_JOINED"]) {
      const registrationStatus = key === "WAITLIST_JOINED" ? "WAITLISTED" : "CONFIRMED";
      expect(sendAgainRefusal({ ...eligible, templateKey: key, registrationStatus, hasLaterSameType: true }), key).not.toBeNull();
    }
    for (const key of ["PAYMENT_RECEIPT", "MERCHANDISE_RECEIPT", "REFUND_NOTICE", "EVENT_ANNOUNCEMENT", "CUSTOM_MESSAGE", "ATTENDEE_SUBSTITUTED"]) {
      expect(sendAgainRefusal({ ...eligible, templateKey: key, hasLaterSameType: true }), key).toBeNull();
    }
  });

  it("does not offer send again when a later email of the type went to the address", async () => {
    fixture(message(), { history: [message({ id: "msg_newer", status: "SENT", recipientEmail: "SAM@example.test", createdAt: new Date("2026-06-02T00:00:00.000Z") })] });
    const timeline = await loadRegistrationTimeline({ eventId: "evt_1", registrationId: "reg_1", permissions: ["VIEW_SENSITIVE_DATA", "MANAGE_COMMUNICATIONS"] });
    expect(timeline!.rows[0]!.canSendAgain).toBe(false);
  });

  it("dates a retry copy by its original, so an older update sent again does not block a newer failed one", () => {
    const at = (day: number) => new Date(`2026-06-0${day}T00:00:00.000Z`);
    const first = message({ id: "u1", createdAt: at(1) });
    const second = message({ id: "u2", createdAt: at(2) });
    const copyOfFirst = message({ id: "u1_copy", retryOfMessageId: "u1", status: "SENT", createdAt: at(3), metadata: null });
    const history = [first, second, copyOfFirst];
    expect(resendHistoryFacts(second, history).hasLaterSameType).toBe(false);
    // The newer original, though failed, is the one to send: neither the old one nor its copy.
    expect(resendHistoryFacts(first, history).hasLaterSameType).toBe(true);
    expect(resendHistoryFacts({ ...copyOfFirst, status: "FAILED" }, history).hasLaterSameType).toBe(true);
    expect(resendHistoryFacts(first, [first, message({ id: "x", status: "SUPPRESSED", createdAt: at(2) })]).hasLaterSameType).toBe(false);
  });
});

describe("sending again (#179)", () => {
  it("makes a new linked row to the same address and audits it, leaving the old row alone", async () => {
    const { create, update, auditCreate } = fixture();
    const operation = await resendTimelineMessage(input);
    expect(operation).toMatchObject({ sourceMessageId: "msg_1", messageId: "msg_copy" });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ retryOfMessageId: "msg_1", recipientEmail: "sam@example.test", registrationId: "reg_1" }) }));
    expect(update).not.toHaveBeenCalled();
    expect(auditCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "MESSAGE_RETRY_CREATED", actorUserId: "usr_1", eventId: "evt_1" }) });
  });

  it.each([
    ["a changed contact address", { contact: "new@example.test" }],
    ["a newer copy", { child: true }],
    ["a later email of the same type", { later: true }],
    ["a registration cancelled since", { status: "CANCELLED" }],
    ["a suppressed address", { suppressed: true }],
  ])("creates nothing for %s", async (_name, options) => {
    const { create } = fixture(message(), options);
    await expect(resendTimelineMessage(input)).rejects.toMatchObject({ code: "MESSAGE_NOT_RETRYABLE" });
    expect(create).not.toHaveBeenCalled();
  });

  it("creates nothing for a staff invitation or general link email, or a copy of one", async () => {
    const original = message({ id: "msg_original", templateKey: "CUSTOM_MESSAGE", metadata: { trigger: "GENERAL_LINK_PENDING" } });
    const copy = fixture(message({ templateKey: "CUSTOM_MESSAGE", retryOfMessageId: "msg_original", metadata: { trigger: "STAFF_MESSAGE_RETRY" } }), { history: [original] });
    await expect(resendTimelineMessage(input)).rejects.toMatchObject({ code: "MESSAGE_NOT_RETRYABLE" });
    expect(copy.create).not.toHaveBeenCalled();
    for (const metadata of [{ trigger: "STAFF_INVITATION_SENT" }, { trigger: "STAFF_INVITATION_APPROVED" }, { trigger: "GENERAL_LINK_REJECTED" }, { staffInvitationId: "inv_1" }]) {
      const { create } = fixture(message({ templateKey: "CUSTOM_MESSAGE", metadata }));
      await expect(resendTimelineMessage(input)).rejects.toMatchObject({ code: "MESSAGE_NOT_RETRYABLE" });
      expect(create).not.toHaveBeenCalled();
    }
  });

  it("creates nothing for a type that carries a security link", async () => {
    const { create } = fixture(message({ templateKey: "REGISTRATION_ACCESS_RECOVERY" }));
    await expect(resendTimelineMessage(input)).rejects.toMatchObject({ code: "MESSAGE_NOT_RETRYABLE" });
    expect(create).not.toHaveBeenCalled();
  });
});

describe("send again route (#179)", () => {
  const context = { params: Promise.resolve({ eventId: "evt_1", registrationId: "reg_1", messageId: "msg_1" }) };
  const request = () => new Request("http://localhost:3000/api/x", {
    method: "POST",
    headers: { "Content-Type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ clientRequestId: input.clientRequestId }),
  });

  it("creates the copy for someone who manages communications and may see contact details", async () => {
    const { create } = fixture();
    mocks.session.mockResolvedValue({ user: { id: "usr_1", globalRole: "SYSTEM_ADMIN" } });
    mocks.membership.mockResolvedValue(null);
    const response = await POST(request(), context);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ operation: { sourceMessageId: "msg_1", messageId: "msg_copy" } });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each(["VIEWER", "FINANCE_MANAGER", "REGISTRATION_MANAGER", "COMMUNICATIONS_MANAGER"])("refuses %s before reading any message", async (role) => {
    const { client } = fixture();
    mocks.session.mockResolvedValue({ user: { id: "usr_1", globalRole: null } });
    mocks.membership.mockResolvedValue({ role, permissions: [] });
    const response = await POST(request(), context);
    expect(response.status).toBe(403);
    expect(client.messageOutbox.findFirst).not.toHaveBeenCalled();
  });
});

describe("timeline links (#179)", () => {
  const source = {
    id: "msg_1",
    eventId: "evt_1",
    metadata: { announcementId: "ann_1" },
    scheduledEmailRecipient: { batch: { id: "batch_1" } },
    invoiceRecipients: [{ delivery: { id: "del_1", invoiceId: "inv_1", eventId: "evt_1" } }],
  };
  const announcements = (eventId: string) => mocks.getPrisma.mockReturnValue({ announcement: { findMany: vi.fn().mockResolvedValue([{ id: "ann_1", eventId }]) } });

  it("links only to what the viewer may open", async () => {
    announcements("evt_1");
    const all = await findTimelineLinks([source], ["VIEW_EVENT", "MANAGE_COMMUNICATIONS", "MANAGE_FINANCE"]);
    expect(all.get("msg_1")!.map((link) => link.href)).toEqual([
      "/communications?event=evt_1&view=announcements#announcement-ann_1",
      "/communications/scheduled?event=evt_1#scheduled-email-batch_1",
      "/finance/invoices/inv_1?event=evt_1#invoice-delivery-del_1",
    ]);
    const viewer = await findTimelineLinks([source], ["VIEW_EVENT"]);
    expect(viewer.get("msg_1")!.map((link) => link.label)).toEqual(["Announcement"]);
    expect((await findTimelineLinks([source], [])).get("msg_1")).toEqual([]);
  });

  it("makes no link to an announcement of another event", async () => {
    announcements("evt_2");
    expect((await findTimelineLinks([source], ["VIEW_EVENT"])).get("msg_1")).toEqual([]);
  });

  it("offers send again only to someone who manages communications", async () => {
    fixture();
    const read = (permissions: ("VIEW_SENSITIVE_DATA" | "MANAGE_COMMUNICATIONS")[]) => loadRegistrationTimeline({ eventId: "evt_1", registrationId: "reg_1", permissions });
    expect((await read(["VIEW_SENSITIVE_DATA"]))!.rows[0]!.canSendAgain).toBe(false);
    expect((await read(["VIEW_SENSITIVE_DATA", "MANAGE_COMMUNICATIONS"]))!.rows[0]!.canSendAgain).toBe(true);
  });
});
