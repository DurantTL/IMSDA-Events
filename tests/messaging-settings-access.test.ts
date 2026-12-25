import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  findActiveMembership: vi.fn(),
  findUnique: vi.fn(),
  upsert: vi.fn(),
  audit: vi.fn(),
}));

/** Ends the call once the save has committed; these tests look only at what was written. */
class SavedSignal extends Error {}

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      await run({
        eventMessageSettings: { findUnique: mocks.findUnique, upsert: mocks.upsert },
        auditLog: { create: mocks.audit },
      });
      throw new SavedSignal();
    },
  }),
}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.findActiveMembership }));

import { PATCH } from "@/app/api/events/[eventId]/messaging-settings/route";

const save = (recipients?: string[]) => PATCH(
  new Request("https://events.example.test/api/settings", {
    method: "PATCH",
    body: JSON.stringify({ senderName: "New name", replyToEmail: "", internalNotificationEmails: recipients }),
  }),
  { params: Promise.resolve({ eventId: "event-1" }) },
);

function member(role: string, permissions: string[] = []) {
  mocks.findActiveMembership.mockResolvedValue({ id: "m-1", role, status: "ACTIVE", permissions });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentSession.mockResolvedValue({ user: { id: "user-1", globalRole: null } });
  mocks.findUnique.mockResolvedValue({ internalNotificationEmails: ["office@example.test", "desk@example.test"] });
});

describe("saving an event's message settings", () => {
  it.each([
    ["leaves the list out", undefined],
    ["sends the saved list back in another order", ["desk@example.test", "Office@example.test"]],
  ])("lets a Communications Manager save the rest when the request %s, keeping the list", async (_label, recipients) => {
    member("COMMUNICATIONS_MANAGER");
    await save(recipients);
    expect(mocks.upsert).toHaveBeenCalledOnce();
    const { update } = mocks.upsert.mock.calls[0]![0];
    expect(update.senderName).toBe("New name");
    expect(update.internalNotificationEmails).toBeUndefined();
  });

  it.each([
    ["adding", ["office@example.test", "desk@example.test", "new@example.test"], []],
    ["replacing", ["new@example.test"], ["VIEW_SENSITIVE_DATA"]],
    ["clearing", [], ["MANAGE_REGISTRATION"]],
  ])("refuses %s recipients without registration access, saving nothing", async (_label, recipients, permissions) => {
    member("COMMUNICATIONS_MANAGER", permissions);
    expect((await save(recipients)).status).toBe(403);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("refuses a first list without registration access when no settings are saved yet", async () => {
    mocks.findUnique.mockResolvedValue(null);
    member("COMMUNICATIONS_MANAGER");
    expect((await save(["new@example.test"])).status).toBe(403);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ["EVENT_ADMIN", []],
    ["COMMUNICATIONS_MANAGER", ["VIEW_SENSITIVE_DATA", "MANAGE_REGISTRATION"]],
  ])("lets %s with %j change the list", async (role, permissions) => {
    member(role, permissions);
    await save(["new@example.test"]);
    expect(mocks.upsert.mock.calls[0]![0].update.internalNotificationEmails).toEqual(["new@example.test"]);
    expect(mocks.audit.mock.calls[0]![0].data.metadata).toMatchObject({ internalRecipientCount: 1, internalRecipientsChanged: true });
  });

  it("starts with an empty list when the first save leaves it out", async () => {
    mocks.findUnique.mockResolvedValue(null);
    member("COMMUNICATIONS_MANAGER");
    await save();
    expect(mocks.upsert.mock.calls[0]![0].create.internalNotificationEmails).toEqual([]);
  });
});
