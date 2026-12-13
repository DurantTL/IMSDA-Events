import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ prisma: {} as Record<string, unknown> }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => state.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/notifications/settings", () => ({ isNotificationEnabled: vi.fn().mockResolvedValue(false) }));
vi.mock("@/modules/information-forms/submission-alert", () => ({ sendInformationFormSubmittedAlert: vi.fn() }));
vi.mock("@/modules/event-debriefs/access", () => ({ debriefFormAccess: vi.fn(), hasAnsweredDebrief: vi.fn() }));

import { blankDisplayOnlyFormDefinition } from "@/modules/information-forms/definition";
import { InformationFormError } from "@/modules/information-forms/errors";
import { storeInformationFormResponse } from "@/modules/information-forms/responses";

describe("sending an answer to a display-only form (#2185)", () => {
  const create = vi.fn();
  beforeEach(() => {
    create.mockReset();
    state.prisma = {
      informationForm: { findUnique: vi.fn().mockResolvedValue({
        id: "form-1", status: "OPEN", fillAccess: "ANYONE_WITH_LINK", purpose: null, opensAt: null, closesAt: null,
        versions: [{ id: "v1", definition: blankDisplayOnlyFormDefinition("Parent handout") }],
      }) },
      informationFormResponse: { findUnique: vi.fn().mockResolvedValue(null), create },
    };
  });

  it("refuses on the server and stores nothing", async () => {
    await expect(storeInformationFormResponse({ formId: "form-1", idempotencyKey: "key-12345678", answers: {} })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    await expect(storeInformationFormResponse({ formId: "form-1", idempotencyKey: "key-12345678", answers: { anything: "x" } })).rejects.toBeInstanceOf(InformationFormError);
    expect(create).not.toHaveBeenCalled();
  });
});
