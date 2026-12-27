import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ removePhotos: vi.fn(), transaction: vi.fn() }));

// Attendee group override reasons (#89) are proven by `npm run test:attendee-groups`.
vi.mock("@/modules/attendee-groups/person-records", () => ({ clearOverrideReasonsForPerson: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/club-chat/push-removal", () => ({ removeClubChatPushForPerson: vi.fn() }));
vi.mock("@/modules/community/erasure", () => ({ removeCommunityVotesAndMentionsForPerson: vi.fn() }));
vi.mock("@/modules/event-photos/erasure", () => ({ markEventPhotosForRemoval: vi.fn(), removeMarkedEventPhotos: vi.fn() }));
vi.mock("@/modules/form-uploads/repository", () => ({ removeFormUploadsForPerson: vi.fn(async () => null) }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ $transaction: mocks.transaction }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/profile-photos/repository", () => ({ removeProfilePhotosForPerson: mocks.removePhotos }));

import { anonymizePerson } from "@/modules/people/anonymization";

function transactionFor(person: { id: string; anonymizedAt: Date | null } | null) {
  const tx = {
    // No youth account in these fixtures.
    // No club records and no legal holds.
    clubRosterMember: { findMany: async () => [] },
    clubParentSubmission: { findMany: async () => [] },
    healthSnapshotHold: { findMany: async () => [] },
    clubQuizShare: { deleteMany: async () => ({ count: 0 }) },
    trainingCourseLink: { deleteMany: async () => ({ count: 0 }) }, trainingCourseCompletion: { deleteMany: async () => ({ count: 0 }) },
    youthAccount: { findUnique: async () => null, findMany: async () => [], updateMany: async () => ({ count: 0 }) },
    $executeRaw: vi.fn(),
    user: { findUnique: vi.fn(async () => ({ globalRole: "SYSTEM_ADMIN" })) },
    personMerge: { findMany: vi.fn(async () => []) },
    person: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => person), updateMany: vi.fn(async () => ({ count: 1 })) },
    personMatchCandidate: { updateMany: vi.fn() },
    exhibitorLead: { updateMany: vi.fn() },
    exhibitorContact: { deleteMany: vi.fn() },
    attendeeAccount: { findMany: vi.fn(async () => []) },
    networkingProfile: { findMany: vi.fn(async () => []), deleteMany: vi.fn() },
    networkingMeeting: { updateMany: vi.fn() },
    networkingReport: { updateMany: vi.fn() },
    personAnonymization: { create: vi.fn() },
  };
  mocks.transaction.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));
}

const input = { personId: "p1", approvedByUserId: "admin", approvalReference: "REQ-12345" };

beforeEach(() => vi.clearAllMocks());

describe("anonymization removes linked staff photos (#1640)", () => {
  it("removes them after the anonymization commits", async () => {
    transactionFor({ id: "p1", anonymizedAt: null });
    mocks.removePhotos.mockImplementation(async () => {
      expect(mocks.transaction).toHaveBeenCalledTimes(1);
    });
    expect(await anonymizePerson(input)).toEqual({ personId: "p1", alreadyAnonymized: false, formFiles: null, records: expect.any(Object) });
    expect(mocks.removePhotos).toHaveBeenCalledWith("p1");
  });

  it("does not remove photos when the person was not found", async () => {
    transactionFor(null);
    await expect(anonymizePerson(input)).rejects.toThrow();
    expect(mocks.removePhotos).not.toHaveBeenCalled();
  });

  it("retries the cleanup on a repeat call", async () => {
    transactionFor({ id: "p1", anonymizedAt: new Date() });
    expect(await anonymizePerson(input)).toEqual({ personId: "p1", alreadyAnonymized: true, formFiles: null, records: expect.any(Object) });
    expect(mocks.removePhotos).toHaveBeenCalledWith("p1");
  });
});
