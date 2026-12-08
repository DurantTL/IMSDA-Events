import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #1685: the direct-contact consent line on the membership application (checked to start), how it reaches the roster,
 * and the family's own control. Synthetic data only.
 */
const mocks = vi.hoisted(() => ({
  memberFindMany: vi.fn(),
  memberFindFirst: vi.fn(),
  memberUpdateMany: vi.fn(),
  writeAuditLog: vi.fn(),
}));
const tx = { clubRosterMember: { findFirst: mocks.memberFindFirst, updateMany: mocks.memberUpdateMany } };
const client = { clubRosterMember: { findMany: mocks.memberFindMany }, $transaction: async (run: (t: typeof tx) => unknown) => run(tx) };

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));

import { withDefaultCheckedAnswers } from "@/components/club-form-state";
import { clubFormTemplateSeeds } from "@/modules/club-forms/definitions";
import { templateSpecProblems } from "@/modules/club-forms/domain";
import { rosterPrefillFromAnswers } from "@/modules/club-forms/roster-mapping";
import { DIRECT_CONTACT_FIELD_KEY, directContactFromAnswer } from "@/modules/club-rosters/domain";
import { registrationFormDefinitionSchema } from "@/modules/forms/definition";
import { FamilyContactError, listFamilyChildren, setFamilyDirectContact } from "@/modules/youth-directory/family-contact";
import { directContactForFamilyChoice, familyContactChoiceSchema, familyContactStatusText } from "@/modules/youth-directory/family-contact-domain";

const membership = clubFormTemplateSeeds.find((seed) => seed.key === "pathfinder_membership_application")!;
const allFields = membership.definition.sections.flatMap((section) => section.fields);
const spec = { definition: membership.definition, sensitiveFieldKeys: membership.sensitiveFieldKeys, birthDateFieldKeys: membership.birthDateFieldKeys, hiddenFieldKeys: [] as string[] };
const NOW = new Date("2026-12-08T15:00:00Z");

describe("the consent line on the membership application", () => {
  const field = allFields.find((candidate) => candidate.key === DIRECT_CONTACT_FIELD_KEY)!;

  it("is an optional checkbox that starts checked, in the parent approval section, with plain wording", () => {
    expect(field.type).toBe("CHECKBOX");
    expect(field.required).toBe(false);
    expect(field.defaultChecked).toBe(true);
    expect(field.label).toBe("The conference youth director may contact our family directly about youth events and opportunities.");
    expect(membership.definition.sections.find((section) => section.id === "sec_approval")!.fields).toContain(field);
  });

  it("bumps the template version so the sync updates the stored form, and the definition is valid", () => {
    expect(membership.version).toBe(5);
    expect(templateSpecProblems({ ...membership, definition: registrationFormDefinitionSchema.parse(membership.definition) })).toEqual([]);
  });

  it("is not sensitive, a birth date or restricted: the club's leaders and staff read it like any plain answer", () => {
    expect(membership.sensitiveFieldKeys).not.toContain(DIRECT_CONTACT_FIELD_KEY);
    expect(membership.birthDateFieldKeys).not.toContain(DIRECT_CONTACT_FIELD_KEY);
    expect(membership.schoolDetailFieldKeys ?? []).not.toContain(DIRECT_CONTACT_FIELD_KEY);
  });

  it("only a checkbox may start checked", () => {
    const bad = { ...membership.definition, sections: [{ ...membership.definition.sections[0]!, fields: [{ ...allFields.find((f) => f.type === "TEXT")!, defaultChecked: true }] }] };
    expect(registrationFormDefinitionSchema.safeParse(bad).success).toBe(false);
  });
});

describe("a box that starts checked", () => {
  const definition = membership.definition;

  it("is checked on a new form", () => {
    expect(withDefaultCheckedAnswers(definition, {})[DIRECT_CONTACT_FIELD_KEY]).toBe(true);
  });

  it("never changes an answer already saved, checked or not", () => {
    expect(withDefaultCheckedAnswers(definition, { [DIRECT_CONTACT_FIELD_KEY]: false })[DIRECT_CONTACT_FIELD_KEY]).toBe(false);
    expect(withDefaultCheckedAnswers(definition, { [DIRECT_CONTACT_FIELD_KEY]: true })[DIRECT_CONTACT_FIELD_KEY]).toBe(true);
  });

  it("leaves other checkboxes unchecked", () => {
    expect(withDefaultCheckedAnswers(definition, {}).approval_agreement).toBeUndefined();
  });
});

describe("how the form's answer reaches the roster", () => {
  it("reads checked as agreed, unchecked as declined, and no answer as not asked", () => {
    expect(directContactFromAnswer(true)).toBe("AGREED");
    expect(directContactFromAnswer(false)).toBe("DECLINED");
    for (const value of [undefined, null, "Yes", "true", 1]) expect(directContactFromAnswer(value)).toBeNull();
  });

  it("is copied by its fixed key even when a stored mapping never named it", () => {
    const mapping = { enabled: true, rosterType: "YOUTH" as const, fields: { fullName: "full_name", birthDate: "birth_date" }, guardians: [] };
    expect(rosterPrefillFromAnswers(mapping, { full_name: "Riley Sample", [DIRECT_CONTACT_FIELD_KEY]: true }, spec).directContact).toBe("AGREED");
    expect(rosterPrefillFromAnswers(mapping, { full_name: "Riley Sample", [DIRECT_CONTACT_FIELD_KEY]: false }, spec).directContact).toBe("DECLINED");
    expect(rosterPrefillFromAnswers(mapping, { full_name: "Riley Sample" }, spec).directContact).toBeNull();
  });

  it("is never taken for a staff member, a form without the box, or a field marked sensitive", () => {
    const answers = { full_name: "Riley Sample", [DIRECT_CONTACT_FIELD_KEY]: true };
    expect(rosterPrefillFromAnswers({ enabled: true, rosterType: "STAFF", fields: { fullName: "full_name", birthDate: "birth_date" }, guardians: [] }, answers, spec).directContact).toBeNull();
    const withoutBox = { ...spec, definition: { ...spec.definition, sections: spec.definition.sections.map((section) => ({ ...section, fields: section.fields.filter((f) => f.key !== DIRECT_CONTACT_FIELD_KEY) })) } };
    expect(rosterPrefillFromAnswers(membership.rosterMapping!, answers, withoutBox).directContact).toBeNull();
    expect(rosterPrefillFromAnswers(membership.rosterMapping!, answers, { ...spec, sensitiveFieldKeys: [DIRECT_CONTACT_FIELD_KEY] }).directContact).toBeNull();
  });
});

describe("the family's choice", () => {
  it("allowing is agreed and removing is withdrawn; the wording says what each means", () => {
    expect(directContactForFamilyChoice(true)).toBe("AGREED");
    expect(directContactForFamilyChoice(false)).toBe("WITHDRAWN");
    expect(familyContactStatusText("AGREED")).toMatch(/may contact/);
    expect(familyContactStatusText("WITHDRAWN")).toMatch(/may not contact/);
    expect(familyContactStatusText(null)).toMatch(/not been asked/);
  });

  it("takes only a member id and a yes or no", () => {
    expect(familyContactChoiceSchema.safeParse({ memberId: "m1", allow: true }).success).toBe(true);
    expect(familyContactChoiceSchema.safeParse({ memberId: "m1", allow: "yes" }).success).toBe(false);
    expect(familyContactChoiceSchema.safeParse({ memberId: "m1", allow: true, email: "x@example.org" }).success).toBe(false);
  });
});

describe("the family's control", () => {
  beforeEach(() => vi.clearAllMocks());

  it("finds only this club year's active youth whose application link went to the verified email", async () => {
    mocks.memberFindMany.mockResolvedValue([{ id: "m1", directContact: null, organization: { name: "Example Pathfinders" }, person: { firstName: "Riley" } }]);
    const children = await listFamilyChildren("Parent@Example.org", NOW);
    expect(children).toEqual([{ memberId: "m1", firstName: "Riley", club: "Example Pathfinders", directContact: null }]);
    const args = mocks.memberFindMany.mock.calls[0]![0];
    expect(args.where).toMatchObject({ clubYear: "2026-27", status: "ACTIVE", attendeeType: "YOUTH" });
    expect(JSON.stringify(args.where)).toContain("parent@example.org");
    expect(JSON.stringify(args.where)).toContain("pathfinder_membership_application");
    // First name and club only: no birth date, grade, school, guardian or health column.
    expect(Object.keys(args.select).sort()).toEqual(["directContact", "id", "organization", "person"]);
  });

  it("shows nothing to an account with no verified email", async () => {
    expect(await listFamilyChildren("", NOW)).toEqual([]);
    expect(await listFamilyChildren(null, NOW)).toEqual([]);
    expect(mocks.memberFindMany).not.toHaveBeenCalled();
  });

  it("removes consent for the person's current and later years, recording the account and time", async () => {
    mocks.memberFindFirst.mockResolvedValue({ id: "m1", personId: "p1", organizationId: "club-a", clubYear: "2026-27", directContact: "AGREED", organization: { name: "Example Pathfinders" }, person: { firstName: "Riley" } });
    mocks.memberUpdateMany.mockResolvedValue({ count: 2 });
    const result = await setFamilyDirectContact({ accountId: "acct-1", verifiedEmail: "parent@example.org", memberId: "m1", allow: false }, NOW);
    expect(result.directContact).toBe("WITHDRAWN");
    expect(mocks.memberUpdateMany).toHaveBeenCalledWith({
      where: { personId: "p1", status: { not: "REMOVED" }, clubYear: { gte: "2026-27" } },
      data: { directContact: "WITHDRAWN", directContactChangedAt: NOW, directContactChangedByAccountId: "acct-1", directContactChangedByUserId: null },
    });
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toMatchObject({ action: "CLUB_ROSTER_DIRECT_CONTACT_CHANGED", entityId: "m1", metadata: { from: "AGREED", to: "WITHDRAWN", changedBy: "FAMILY", actorAttendeeAccountId: "acct-1", rowsChanged: 2 } });
    expect(JSON.stringify(audit)).not.toMatch(/Riley|parent@example|Example Pathfinders/);
  });

  it("restores it with allow", async () => {
    mocks.memberFindFirst.mockResolvedValue({ id: "m1", personId: "p1", organizationId: "club-a", clubYear: "2026-27", directContact: "WITHDRAWN", organization: { name: "X" }, person: { firstName: "Riley" } });
    mocks.memberUpdateMany.mockResolvedValue({ count: 1 });
    expect((await setFamilyDirectContact({ accountId: "acct-1", verifiedEmail: "parent@example.org", memberId: "m1", allow: true }, NOW)).directContact).toBe("AGREED");
  });

  it("treats another family's child, or an account with no email, as not found and writes nothing", async () => {
    mocks.memberFindFirst.mockResolvedValue(null);
    await expect(setFamilyDirectContact({ accountId: "acct-2", verifiedEmail: "other@example.org", memberId: "m1", allow: false }, NOW)).rejects.toBeInstanceOf(FamilyContactError);
    await expect(setFamilyDirectContact({ accountId: "acct-2", verifiedEmail: null, memberId: "m1", allow: false }, NOW)).rejects.toBeInstanceOf(FamilyContactError);
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    // The lookup is scoped to the account's own email, never to an id alone.
    expect(JSON.stringify(mocks.memberFindFirst.mock.calls[0]![0].where)).toContain("other@example.org");
  });
});
