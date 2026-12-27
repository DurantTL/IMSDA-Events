import { beforeEach, describe, expect, it, vi } from "vitest";

/** "Email this group" (#89): the server reads who is in the group at preview and at send. Synthetic data only. */
const mocks = vi.hoisted(() => ({
  session: vi.fn(), membership: vi.fn(), moduleOn: { value: true },
  ids: vi.fn(), preview: vi.fn(), enqueue: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.session }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.membership }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: async () => mocks.moduleOn.value }));
vi.mock("@/modules/bulk-actions/message-approvals", () => ({ isReservedBatchId: async () => false }));
vi.mock("@/modules/communications/messaging-repository", () => ({ getSelectedAudiencePreview: mocks.preview, enqueueSelectedAudienceBatch: mocks.enqueue }));
vi.mock("@/modules/attendee-groups/repository", async (importOriginal) => ({ ...await importOriginal<typeof import("@/modules/attendee-groups/repository")>(), loadGroupRegistrationIds: mocks.ids }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({}) }));

import { POST } from "@/app/api/events/[eventId]/selected-audience-messages/route";

const context = { params: Promise.resolve({ eventId: "event-1" }) };
const post = (body: unknown) => POST(new Request("https://events.imsda.test/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), context);
const preview = () => post({ mode: "preview", templateKey: "EVENT_ANNOUNCEMENT", attendeeGroupId: "g1" });
const send = (groupMatchedCount: number) => post({
  batchId: "6f1f0c2e-6a55-4b51-9d4e-0d0c0a0b0c0d", templateKey: "EVENT_ANNOUNCEMENT", attendeeGroupId: "g1", groupMatchedCount,
  announcementTitle: "Synthetic", announcementBody: "Synthetic", previewFingerprint: "a".repeat(64),
});
const as = (permissions: string[]) => mocks.membership.mockResolvedValue({ eventId: "event-1", userId: "u1", role: "READ_ONLY_STAFF", status: "ACTIVE", permissions });
const many = (count: number) => Array.from({ length: count }, (_, index) => `r${index}`);

beforeEach(() => {
  mocks.moduleOn.value = true;
  mocks.session.mockResolvedValue({ user: { id: "u1", email: "u@example.org", displayName: "Staff Sample", globalRole: null } });
  as(["MANAGE_COMMUNICATIONS", "MANAGE_REGISTRATION"]);
  mocks.ids.mockReset().mockResolvedValue(["r1", "r2"]);
  mocks.preview.mockReset().mockResolvedValue({ fingerprint: "a".repeat(64) });
  mocks.enqueue.mockReset().mockResolvedValue({});
});

describe("emailing an attendee group (#89)", () => {
  it("previews and sends the registrations in the group at that moment", async () => {
    expect((await (await preview()).json()).groupSelection).toEqual({ matchedCount: 2, registrationIds: ["r1", "r2"] });
    expect(mocks.preview).toHaveBeenLastCalledWith("event-1", "EVENT_ANNOUNCEMENT", ["r1", "r2"]);
    mocks.ids.mockResolvedValue(["r1", "r3"]);
    expect((await send(2)).status).toBe(201);
    // The send's own fingerprint check refuses it when this differs from what was reviewed.
    expect(mocks.enqueue.mock.lastCall![1]).toMatchObject({ registrationIds: ["r1", "r3"], previewFingerprint: "a".repeat(64) });
    expect(mocks.enqueue.mock.lastCall![1]).not.toHaveProperty("attendeeGroupId");
  });

  it("holds at 250 and refuses a send when the group's size changed since the review", async () => {
    mocks.ids.mockResolvedValue(many(251));
    expect((await (await preview()).json()).groupSelection).toEqual({ matchedCount: 251, registrationIds: many(250) });
    const stale = await send(250);
    expect(stale.status).toBe(409);
    expect((await stale.json()).groupSelection).toEqual({ matchedCount: 251, registrationIds: many(250) });
    expect(mocks.enqueue).not.toHaveBeenCalled();
    mocks.ids.mockResolvedValue([]);
    expect((await preview()).status).toBe(409);
  });

  it("needs the communications and registration permissions and the module on", async () => {
    for (const permissions of [["MANAGE_COMMUNICATIONS"], ["MANAGE_REGISTRATION"]]) {
      as(permissions);
      expect((await preview()).status).toBe(403);
    }
    as(["MANAGE_COMMUNICATIONS", "MANAGE_REGISTRATION"]);
    mocks.moduleOn.value = false;
    expect((await preview()).status).toBe(409);
    expect(mocks.ids).not.toHaveBeenCalled();
    expect(mocks.preview).not.toHaveBeenCalled();
  });
});
