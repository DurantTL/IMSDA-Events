import { beforeEach, describe, expect, it, vi } from "vitest";

/** The Adventurer membership application and its club-kind limit. Clubs and people are synthetic. */
const mocks = vi.hoisted(() => ({
  templateFindMany: vi.fn(),
  templateFindFirst: vi.fn(),
  templateFindUnique: vi.fn(),
  orgFindUnique: vi.fn(),
  orgFindMany: vi.fn(),
  linkFindUnique: vi.fn(),
  memberFindMany: vi.fn(),
  submissionFindMany: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    clubFormTemplate: { findMany: mocks.templateFindMany, findFirst: mocks.templateFindFirst, findUnique: mocks.templateFindUnique },
    organization: { findUnique: mocks.orgFindUnique, findMany: mocks.orgFindMany },
    clubFormLink: { findUnique: mocks.linkFindUnique },
    clubRosterMember: { findMany: mocks.memberFindMany },
    clubFormSubmission: { findMany: mocks.submissionFindMany },
    $transaction: mocks.transaction,
  }),
}));
vi.mock("@/modules/communications/account-email", () => ({ isAccountEmailConfigured: () => true, getAccountEmailSender: () => ({ name: "n", address: "a@example.test", replyTo: null }) }));

import { createClubFormTemplate } from "@/modules/club-forms/builder";
import { clubFormAllowsClubKind, clubFormOnlyClubKind, clubFormTemplateSeeds } from "@/modules/club-forms/definitions";
import type { ClubFormsViewer } from "@/modules/club-forms/domain";
import { createClubFormLink, resolveClubFormLinkForFill, submitClubFormViaLink } from "@/modules/club-forms/links";
import { resolveOpenApplication } from "@/modules/club-forms/open-applications";
import { getRequiredFormsStatus } from "@/modules/club-forms/required";
import { rosterMappingProblems } from "@/modules/club-forms/roster-mapping";
import { saveClubFormSubmission } from "@/modules/club-forms/submissions";
import { getEnabledClubFormTemplate, listEnabledClubFormTemplates, setClubFormTemplateFillMode } from "@/modules/club-forms/templates";

const KEY = "adventurer_membership_application";
const seed = clubFormTemplateSeeds.find((candidate) => candidate.key === KEY)!;
const fields = seed.definition.sections.flatMap((section) => section.fields);
const stored = { id: "tpl-adv", ...seed, hiddenFieldKeys: [], rosterMapping: null, enabled: true, customizedAt: null };
const viewer = { kind: "CLUB_LEADER", organizationId: "club-p", role: "DIRECTOR", actor: { kind: "ATTENDEE", accountId: "acct" } } as unknown as ClubFormsViewer;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.templateFindFirst.mockResolvedValue(stored);
  mocks.templateFindUnique.mockResolvedValue({ ...stored, fillMode: "OPEN_APPLICATION" });
  mocks.orgFindUnique.mockResolvedValue({ type: "CLUB", isActive: true, name: "Sample Pathfinders", clubKind: "PATHFINDER" });
});

describe("the Adventurer Club Membership Application seed", () => {
  it("asks the paper form's questions, seals the birth date and asks no health question", () => {
    expect(fields.map((field) => field.key)).toEqual(expect.arrayContaining(["child_name", "birth_date", "grade", "parent_names", "phone_home", "phone_emergency", "church", "school", "classes_invested", "child_signature", "approval_agreement", "parent_signature", "parent_name", "cell_phone", "email"]));
    expect(seed.sensitiveFieldKeys).toEqual(["birth_date"]);
    expect(seed.birthDateFieldKeys).toEqual(["birth_date"]);
    expect(fields.find((field) => field.key === "grade")!.options).toEqual(["Pre-K", "Kindergarten", "1st", "2nd", "3rd", "4th"]);
    expect(fields.find((field) => field.key === "classes_invested")!.options).toHaveLength(6);
    expect(seed.sectionNotes.sec_approval.filter((note) => /^[1-5]\. /.test(note))).toHaveLength(5);
    expect(fields.map((field) => field.label).join(" ")).not.toMatch(/health|medical|allerg|insurance/i);
  });

  it("ships a roster mapping that is off and valid if turned on", () => {
    expect(seed.rosterMapping!.enabled).toBe(false);
    expect(rosterMappingProblems({ ...seed.rosterMapping!, enabled: true }, seed)).toEqual([]);
  });
});

describe("Adventurer-only forms stay with Adventurer clubs", () => {
  it("limits only the Adventurer forms; every other seed is open to both kinds", () => {
    expect(clubFormOnlyClubKind(KEY)).toBe("ADVENTURER");
    for (const other of clubFormTemplateSeeds.filter((candidate) => candidate.key !== KEY && candidate.key !== `${KEY}_es`)) {
      expect(clubFormAllowsClubKind(other.key, "PATHFINDER"), other.key).toBe(true);
      expect(clubFormAllowsClubKind(other.key, "ADVENTURER"), other.key).toBe(true);
    }
    expect(clubFormAllowsClubKind(KEY, undefined)).toBe(false);
  });

  it("leaves it out of a Pathfinder club's list and refuses to open it, even when on", async () => {
    mocks.templateFindMany.mockResolvedValue([{ key: KEY, name: seed.name, description: "", fillMode: "FAMILY" }]);
    expect(await listEnabledClubFormTemplates("PATHFINDER")).toEqual([]);
    expect((await listEnabledClubFormTemplates("ADVENTURER")).map((row) => row.key)).toEqual([KEY]);
    await expect(getEnabledClubFormTemplate(KEY, "PATHFINDER")).rejects.toMatchObject({ code: "TEMPLATE_NOT_FOUND" });
    await expect(getEnabledClubFormTemplate(KEY, "ADVENTURER")).resolves.toMatchObject({ key: KEY });
  });

  it("refuses a Pathfinder director's fill and send", async () => {
    await expect(saveClubFormSubmission(viewer, { organizationId: "club-p", templateKey: KEY, answers: {}, submit: false })).rejects.toMatchObject({ code: "TEMPLATE_NOT_FOUND" });
    await expect(createClubFormLink(viewer, { organizationId: "club-p", templateKey: KEY, recipientEmail: "family@example.test" })).rejects.toMatchObject({ code: "TEMPLATE_NOT_FOUND" });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("refuses a private link that belongs to a Pathfinder club", async () => {
    mocks.linkFindUnique.mockResolvedValue({ status: "OPEN", expiresAt: new Date(Date.now() + 86_400_000), outingId: null, organization: { isActive: true, type: "CLUB", clubKind: "PATHFINDER" }, template: stored });
    const token = "a".repeat(32);
    await expect(resolveClubFormLinkForFill(token)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    await expect(submitClubFormViaLink(token, {})).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
  });

  it("is never a public open application, and can't be made one", async () => {
    await expect(resolveOpenApplication(KEY)).rejects.toMatchObject({ code: "TEMPLATE_NOT_FOUND" });
    await expect(setClubFormTemplateFillMode(KEY, "OPEN_APPLICATION", "user")).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("can't be copied in the builder", async () => {
    mocks.transaction.mockImplementation(async (run: (tx: unknown) => unknown) => run({}));
    await expect(createClubFormTemplate({ name: "Copy", copyFromKey: KEY }, "user")).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("is owed only by Adventurer clubs when required", async () => {
    mocks.templateFindMany.mockResolvedValue([{ id: "tpl-adv", key: KEY, name: seed.name, requirement: "ONCE_PER_CLUB_YEAR", requiredRoles: [] }]);
    mocks.orgFindMany.mockResolvedValue([
      { id: "club-p", name: "Sample Pathfinders", clubKind: "PATHFINDER", parentOrganization: null },
      { id: "club-a", name: "Sample Adventurers", clubKind: "ADVENTURER", parentOrganization: null },
    ]);
    mocks.submissionFindMany.mockResolvedValue([]);
    const status = await getRequiredFormsStatus("2026-27");
    expect(status.map((row) => [row.id, row.items.length])).toEqual([["club-p", 0], ["club-a", 1]]);
  });
});
