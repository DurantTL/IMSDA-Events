/**
 * Parent sign-up and the saved draft (#485): a draft keeps a roster person's answers under their member id and only
 * class picks under "member:<id>". Also: a change waiting for the director can't be "overridden" by conference staff.
 * Synthetic values only.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  draft: {
    draftKey: "", teamName: "", organizationId: "club-1", locationId: null, revision: 3, guests: [], responses: {}, rosterAges: {}, rosterAgeSaveOff: [],
    selectedMemberIds: ["member-1", "member-2"],
    attendeeResponses: { "member-1": { shirt_note: "Small" }, "member-2": { shirt_note: "Large" } } as Record<string, Record<string, unknown>>,
    honorSelections: { "member:member-1": ["class-a"] } as Record<string, string[]>,
  },
  saveDraft: vi.fn(async () => undefined),
  updateDraft: vi.fn(async () => ({ count: 1 })),
  submission: null as null | Record<string, unknown>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    clubEventRegistration: { findMany: async () => [] },
    clubRegistrationDraft: {
      findMany: async () => [mocks.draft],
      findUnique: async () => mocks.draft,
      updateMany: mocks.updateDraft,
    },
    clubParentSubmission: { findFirst: async () => mocks.submission },
  }),
}));
vi.mock("@/modules/club-registrations/repository", () => ({
  recordFromJson: (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}),
  saveClubRegistrationDraft: mocks.saveDraft,
  getClubEventWorkspace: async () => ({ draft: mocks.draft, roster: [{ memberId: "member-1" }, { memberId: "member-2" }] }),
  ClubRegistrationError: class extends Error {},
}));

// The modules pull in a large graph; load them once so the first test does not time out on a busy runner.
beforeAll(async () => {
  await import("@/modules/parent-signups/apply");
  await import("@/modules/parent-signups/review");
}, 60_000);

beforeEach(() => {
  mocks.saveDraft.mockClear();
  mocks.updateDraft.mockClear();
});

describe("a child in a saved draft", () => {
  it("is found with their answers and class picks", async () => {
    const { findPlacement } = await import("@/modules/parent-signups/apply");
    expect(await findPlacement("club-1", "event-1", "member-1")).toMatchObject({
      kind: "DRAFT", responses: { shirt_note: "Small" }, classOfferingIds: ["class-a"],
    });
  });

  it("takes a contact answer under their member id", async () => {
    const { applyContactAnswers } = await import("@/modules/parent-signups/apply");
    await applyContactAnswers("club-1", "event-1", "member-1", { child_phone: "(515) 555-0100" });
    expect(mocks.updateDraft).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        attendeeResponses: {
          "member-1": { shirt_note: "Small", child_phone: "(515) 555-0100" },
          "member-2": { shirt_note: "Large" },
        },
      }),
    }));
  });
});

describe("a draft saved while a contact answer is being written", () => {
  it("reads the draft again and writes onto the newer answers", async () => {
    const { applyContactAnswers } = await import("@/modules/parent-signups/apply");
    mocks.updateDraft.mockImplementationOnce(async () => {
      mocks.draft.attendeeResponses = { ...mocks.draft.attendeeResponses, "member-1": { shirt_note: "Medium" } };
      return { count: 0 };
    });
    await applyContactAnswers("club-1", "event-1", "member-1", { child_phone: "(515) 555-0100" });
    expect(mocks.updateDraft).toHaveBeenCalledTimes(2);
    expect(mocks.updateDraft).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        attendeeResponses: expect.objectContaining({ "member-1": { shirt_note: "Medium", child_phone: "(515) 555-0100" } }),
      }),
    }));
  });
});

describe("a child taken off the draft while a contact answer is being written", () => {
  it("has nothing written for them", async () => {
    const { applyContactAnswers } = await import("@/modules/parent-signups/apply");
    const selected = mocks.draft.selectedMemberIds;
    mocks.updateDraft.mockImplementationOnce(async () => {
      mocks.draft.selectedMemberIds = ["member-2"];
      return { count: 0 };
    });
    await applyContactAnswers("club-1", "event-1", "member-1", { child_phone: "(515) 555-0100" });
    expect(mocks.updateDraft).toHaveBeenCalledTimes(1);
    mocks.draft.selectedMemberIds = selected;
  });
});

describe("a conference override", () => {
  it("is refused while a change waits for the director, so an approved child is never removed by it", async () => {
    mocks.submission = { id: "signup-1", revision: 2, status: "PENDING", decidedAt: new Date(), addedToEvent: true };
    const { decideSubmission } = await import("@/modules/parent-signups/review");
    await expect(decideSubmission({ eventId: "event-1" }, "signup-1", { decision: "DECLINE", revision: 2, reason: "Synthetic reason" }, { kind: "CONFERENCE", userId: "user-1" }))
      .rejects.toMatchObject({ code: "NOT_POSSIBLE" });
  });
});

describe("leaving classes out over several tries", () => {
  it("keeps the earlier ones, and drops one the director then ticks", async () => {
    const { classesToSkip } = await import("@/modules/parent-signups/domain");
    const first = classesToSkip([], [{ id: "class-b", confirmable: false }], []);
    expect(first).toEqual(["class-b"]);
    expect(classesToSkip(first, [{ id: "class-d", confirmable: false }], [])).toEqual(["class-b", "class-d"]);
    expect(classesToSkip(first, [{ id: "class-b", confirmable: true }], ["class-b"])).toEqual([]);
  });
});
