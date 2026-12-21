import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ prisma: {} as Record<string, unknown> }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => state.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/notifications/settings", () => ({ isNotificationEnabled: vi.fn().mockResolvedValue(false) }));
vi.mock("@/modules/information-forms/submission-alert", () => ({ sendInformationFormSubmittedAlert: vi.fn() }));
vi.mock("@/modules/event-debriefs/access", () => ({ debriefFormAccess: vi.fn(), hasAnsweredDebrief: vi.fn() }));

import { parseInformationFormDefinition } from "@/modules/information-forms/definition";
import { buildInformationFormResponsesCsv, labelAnswers, storeInformationFormResponse } from "@/modules/information-forms/responses";

const definition = parseInformationFormDefinition({
  title: "Camp notice", description: "", confirmationMessage: "Thank you.",
  sections: [{
    id: "section_one", title: "Notice", description: "",
    fields: [
      { id: "field_a", key: "welcome", label: "Welcome", helpText: "", type: "INFORMATION", scope: "REGISTRATION", required: false, options: [], information: { text: "Bring a water bottle." } },
      { id: "field_b", key: "comments", label: "Comments", helpText: "", type: "LONG_TEXT", scope: "REGISTRATION", required: false, options: [] },
    ],
  }],
});

describe("an information block never holds an answer (#2185)", () => {
  const create = vi.fn();
  beforeEach(() => {
    create.mockReset().mockResolvedValue({ id: "response-1", submittedAt: new Date("2026-12-12T00:00:00Z") });
  });

  it("does not store a forged answer under a block key", async () => {
    state.prisma = {
      informationForm: { findUnique: vi.fn().mockResolvedValue({
        id: "form-1", status: "OPEN", fillAccess: "ANYONE_WITH_LINK", purpose: null, opensAt: null, closesAt: null,
        versions: [{ id: "v1", definition }],
      }) },
      informationFormResponse: { findUnique: vi.fn().mockResolvedValue(null), create },
      informationFormSignatureEvidence: { createMany: vi.fn().mockResolvedValue({ count: 0 }) },
      $transaction: async (work: (client: unknown) => unknown) => work(state.prisma),
    };
    await storeInformationFormResponse({ formId: "form-1", idempotencyKey: "key-12345678", answers: { welcome: "forged", comments: "Looking forward to it" } });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]![0].data.answers).toEqual({ comments: "Looking forward to it" });
  });

  it("does not show or export an answer under a block key that is already stored", async () => {
    expect(labelAnswers(definition, { welcome: "forged", comments: "Fine" }).map((answer) => answer.key)).toEqual(["comments"]);
    state.prisma = {
      informationForm: { findFirst: vi.fn().mockResolvedValue({ id: "form-1", name: "Camp notice", slug: "camp-notice" }) },
      informationFormVersion: { findMany: vi.fn().mockResolvedValue([{ versionNumber: 1, definition }]) },
      informationFormResponse: {
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([{ answers: { welcome: "forged-text", comments: "Fine" }, attendeeAccountId: null, submittedAt: new Date("2026-12-12T00:00:00Z"), version: { versionNumber: 1 } }]),
      },
    };
    const { csv } = await buildInformationFormResponsesCsv({ scope: "GENERAL" }, "form-1", "user-1");
    expect(csv).toContain("Comments");
    expect(csv).not.toContain("Welcome");
    expect(csv).not.toContain("forged-text");
  });
});
