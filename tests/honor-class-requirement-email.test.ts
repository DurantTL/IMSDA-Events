import { beforeEach, describe, expect, it, vi } from "vitest";

// The "What to bring" email for a class with a special requirement. Synthetic data only.

const mocks = vi.hoisted(() => ({ changes: vi.fn(), enrollments: vi.fn(), upsert: vi.fn(), deliver: vi.fn() }));

const hold = vi.hoisted(() => ({ note: null as string | null }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ honorClassChange: { findMany: mocks.changes }, honorEnrollment: { findMany: mocks.enrollments }, messageOutbox: { upsert: mocks.upsert } }) }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.imsda.test" }) }));
vi.mock("@/modules/communications/effective-delivery", () => ({ loadEventEmailSettings: async () => ({ deliveryMode: "LOCAL_CAPTURE", senderName: "Sample", senderEmail: null, replyToEmail: null }) }));
vi.mock("@/modules/communications/delivery-hold", () => ({ suppressionNote: () => hold.note }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/modules/communications/messaging-repository", () => ({ processQueuedMessageIdsAfterCommit: mocks.deliver }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "Sample Events" }) }));
vi.mock("@/modules/honors/waitlist-repository", () => ({ contactOf: () => ({ email: "director@example.test", name: "Sam Director" }) }));

import { sendClassRequirementEmails } from "@/modules/honors/class-requirement-emails";

const enrollment = (requirementNote: string) => ({
  offeringId: "o1",
  registrationId: "r1",
  organizationId: "club-1",
  offering: { requirementNote, session: { name: "Sabbath" }, honors: [{ position: 0, honor: { id: "h1", code: "SYN-1", name: "Lashing" } }] },
  registration: { eventId: "e1", event: { name: "Honors Weekend" } },
});

beforeEach(() => {
  vi.clearAllMocks();
  hold.note = null;
  mocks.changes.mockResolvedValue([{ offeringId: "o1", enrollmentId: "en1" }, { offeringId: "o1", enrollmentId: "en2" }]);
  mocks.upsert.mockResolvedValue({ id: "m1", status: "PENDING" });
});

describe("class requirement email", () => {
  it("sends the requirement once to whoever registered, however many youth joined, and names no youth", async () => {
    mocks.enrollments.mockResolvedValue([enrollment("Rope: 120 feet\nSticks: 10"), enrollment("Rope: 120 feet\nSticks: 10")]);
    await sendClassRequirementEmails(["c1", "c2"]);
    expect(mocks.changes.mock.calls[0]![0].where).toMatchObject({ kind: "JOINED" });
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    const { create, where } = mocks.upsert.mock.calls[0]![0];
    expect(where.idempotencyKey).toMatch(/^honor-class-requirements:r1:o1:[0-9a-f]{16}$/);
    expect(create).toMatchObject({ recipientEmail: "director@example.test", templateKey: "HONOR_CLASS_REQUIREMENTS", subjectSnapshot: "What to bring for Lashing: Honors Weekend" });
    expect(create.bodyTextSnapshot).toContain("Rope: 120 feet\nSticks: 10");
    expect(create.bodyTextSnapshot).toContain("https://events.imsda.test/account/clubs/club-1/events/e1");
    expect(mocks.deliver).toHaveBeenCalledWith(["m1"]);
  });

  it("writes nothing while the event's email is paused, so a later sign-up can still send it", async () => {
    hold.note = "Paused.";
    mocks.enrollments.mockResolvedValue([enrollment("Rope")]);
    await sendClassRequirementEmails(["c1"]);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("still sends the other classes when one can't be queued", async () => {
    mocks.enrollments.mockResolvedValue([enrollment("Rope"), { ...enrollment("Boots"), offeringId: "o2" }]);
    mocks.upsert.mockRejectedValueOnce(new Error("nope"));
    await sendClassRequirementEmails(["c1", "c2"]);
    expect(mocks.deliver).toHaveBeenCalledWith(["m1"]);
  });

  it("sends nothing when nobody joined a class with a requirement", async () => {
    mocks.changes.mockResolvedValue([]);
    await sendClassRequirementEmails(["c1"]);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
});
