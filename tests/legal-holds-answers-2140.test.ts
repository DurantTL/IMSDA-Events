import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: vi.fn() }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/access/tokens", () => ({ hashOpaqueToken: vi.fn() }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: vi.fn() }));

import { removeSubmissionAndLink } from "@/modules/club-forms/links";
import { answersHeld, clubFormAnswersUnderHold, loadActiveHoldTargets } from "@/modules/legal-holds/answers-under-hold";

/** Legal holds cover health-type form answers (#2140): a held club form is not deleted. Synthetic ids only. */

function makeTx(options: { hasSensitiveAnswers: boolean; personId: string | null; heldPersons: number }) {
  return {
    $executeRaw: vi.fn(async () => 0),
    clubFormSubmission: {
      findUnique: vi.fn(async () => ({ hasSensitiveAnswers: options.hasSensitiveAnswers, rosterMember: options.personId ? { personId: options.personId } : null })),
      delete: vi.fn(async () => ({})),
    },
    healthSnapshotHold: { count: vi.fn(async () => options.heldPersons), findMany: vi.fn(async () => []) },
    clubFormDeletionRequest: { updateMany: vi.fn(async () => ({ count: 0 })) },
    clubFormLink: { delete: vi.fn(async () => ({})) },
    messageOutbox: { updateMany: vi.fn(async () => ({ count: 0 })) },
  };
}
const submission = { id: "sub-1", linkId: null, link: null };

beforeEach(() => vi.clearAllMocks());

describe("holds on people and events", () => {
  it("lists the people and events under an active hold", async () => {
    const client = { healthSnapshotHold: { findMany: vi.fn(async () => [{ scope: "PERSON", personId: "p-1", eventId: null }, { scope: "EVENT", personId: null, eventId: "e-1" }]) } };
    const targets = await loadActiveHoldTargets(client as never);
    expect(client.healthSnapshotHold.findMany).toHaveBeenCalledWith({ where: { liftedAt: null }, select: { scope: true, personId: true, eventId: true } });
    expect(answersHeld(targets, { personId: "p-1" })).toBe(true);
    expect(answersHeld(targets, { eventId: "e-1" })).toBe(true);
    expect(answersHeld(targets, { personId: "p-2", eventId: "e-2" })).toBe(false);
    expect(answersHeld(targets, {})).toBe(false);
  });
});

describe("a club form under a hold", () => {
  it("is held when it has sensitive answers and its member's person has an active hold", async () => {
    const tx = makeTx({ hasSensitiveAnswers: true, personId: "p-1", heldPersons: 1 });
    await expect(clubFormAnswersUnderHold(tx as never, "sub-1")).resolves.toBe(true);
    expect(tx.healthSnapshotHold.count).toHaveBeenCalledWith({ where: { liftedAt: null, scope: "PERSON", personId: "p-1" } });
  });

  it("is not held without sensitive answers, without a person, or without a hold", async () => {
    await expect(clubFormAnswersUnderHold(makeTx({ hasSensitiveAnswers: false, personId: "p-1", heldPersons: 1 }) as never, "sub-1")).resolves.toBe(false);
    await expect(clubFormAnswersUnderHold(makeTx({ hasSensitiveAnswers: true, personId: null, heldPersons: 1 }) as never, "sub-1")).resolves.toBe(false);
    await expect(clubFormAnswersUnderHold(makeTx({ hasSensitiveAnswers: true, personId: "p-1", heldPersons: 0 }) as never, "sub-1")).resolves.toBe(false);
  });

  it("is not deleted while held, and is once the hold is lifted", async () => {
    const held = makeTx({ hasSensitiveAnswers: true, personId: "p-1", heldPersons: 1 });
    await expect(removeSubmissionAndLink(held as never, submission)).rejects.toMatchObject({ code: "UNDER_LEGAL_HOLD" });
    expect(held.clubFormSubmission.delete).not.toHaveBeenCalled();
    expect(held.clubFormDeletionRequest.updateMany).not.toHaveBeenCalled();

    const lifted = makeTx({ hasSensitiveAnswers: true, personId: "p-1", heldPersons: 0 });
    await removeSubmissionAndLink(lifted as never, submission);
    expect(lifted.clubFormSubmission.delete).toHaveBeenCalledWith({ where: { id: "sub-1" } });
  });
});
