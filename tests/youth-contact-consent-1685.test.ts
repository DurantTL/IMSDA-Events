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
  listDirectedClubs: vi.fn(),
}));
const tx = { clubRosterMember: { findMany: mocks.memberFindMany, findFirst: mocks.memberFindFirst, updateMany: mocks.memberUpdateMany } };
const client = { clubRosterMember: { findMany: mocks.memberFindMany }, $transaction: async (run: (t: typeof tx) => unknown) => run(tx) };

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));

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

const PARENT = { id: "acct-1", verifiedEmail: "parent@example.org" };

describe("the family's control", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listDirectedClubs.mockResolvedValue([]);
  });

  it("finds only this club year's active youth whose application link went to the verified email", async () => {
    mocks.memberFindMany
      .mockResolvedValueOnce([{ personId: "p1" }, { personId: "p1" }])
      .mockResolvedValueOnce([{ id: "m1", personId: "p1", organizationId: "club-a", directContact: null, organization: { name: "Example Pathfinders" }, person: { firstName: "Riley" } }]);
    const children = await listFamilyChildren({ id: "acct-1", verifiedEmail: "Parent@Example.org" }, NOW);
    expect(children).toEqual([{ memberId: "m1", firstName: "Riley", club: "Example Pathfinders", directContact: null }]);
    // The family is found through any year's submitted application; the child through the person's current row.
    const lookup = mocks.memberFindMany.mock.calls[0]![0];
    expect(JSON.stringify(lookup.where)).toContain("parent@example.org");
    expect(JSON.stringify(lookup.where)).toContain("pathfinder_membership_application");
    expect(JSON.stringify(lookup.where)).not.toContain("clubYear");
    const args = mocks.memberFindMany.mock.calls[1]![0];
    expect(args.where).toMatchObject({ clubYear: "2026-27", status: "ACTIVE", attendeeType: "YOUTH", personId: { in: ["p1"] } });
    // First name and club only: no birth date, grade, school, guardian or health column.
    expect(Object.keys(args.select).sort()).toEqual(["directContact", "id", "organization", "organizationId", "person", "personId"]);
  });

  it("shows a carried-forward or transferred row, which has no submission of its own, through the person", async () => {
    // The only submission is on last year's (or the old club's) row; this year's row just shares the person.
    mocks.memberFindMany
      .mockResolvedValueOnce([{ personId: "p1" }])
      .mockResolvedValueOnce([{ id: "m-new", personId: "p1", organizationId: "club-b", directContact: "AGREED", organization: { name: "New Club" }, person: { firstName: "Riley" } }]);
    expect(await listFamilyChildren(PARENT, NOW)).toEqual([{ memberId: "m-new", firstName: "Riley", club: "New Club", directContact: "AGREED" }]);
    expect(JSON.stringify(mocks.memberFindMany.mock.calls[1]![0].where)).not.toContain("clubFormSubmissions");
  });

  it("shows nothing when no application went to the email", async () => {
    mocks.memberFindMany.mockResolvedValueOnce([]);
    expect(await listFamilyChildren({ id: "acct-9", verifiedEmail: "nobody@example.org" }, NOW)).toEqual([]);
    expect(mocks.memberFindMany).toHaveBeenCalledTimes(1);
  });

  it("shows nothing to an account with no verified email", async () => {
    expect(await listFamilyChildren({ id: "acct-1", verifiedEmail: "" }, NOW)).toEqual([]);
    expect(await listFamilyChildren({ id: "acct-1", verifiedEmail: null }, NOW)).toEqual([]);
    expect(mocks.memberFindMany).not.toHaveBeenCalled();
  });

  it("removes consent for the person's current and later years, recording the account and time", async () => {
    mocks.memberFindMany.mockResolvedValue([{ personId: "p1" }]);
    mocks.memberFindFirst.mockResolvedValue({ id: "m1", personId: "p1", organizationId: "club-a", clubYear: "2026-27", directContact: "AGREED", organization: { name: "Example Pathfinders" }, person: { firstName: "Riley" } });
    mocks.memberUpdateMany.mockResolvedValue({ count: 2 });
    const result = await setFamilyDirectContact({ accountId: "acct-1", verifiedEmail: "parent@example.org", memberId: "m1", allow: false }, NOW);
    expect(result.directContact).toBe("WITHDRAWN");
    expect(mocks.memberUpdateMany).toHaveBeenCalledWith({
      where: { personId: "p1", attendeeType: "YOUTH", status: { not: "REMOVED" }, clubYear: { gte: "2026-27" } },
      data: { directContact: "WITHDRAWN", directContactChangedAt: NOW, directContactChangedByAccountId: "acct-1", directContactChangedByUserId: null },
    });
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toMatchObject({ action: "CLUB_ROSTER_DIRECT_CONTACT_CHANGED", entityId: "m1", metadata: { from: "AGREED", to: "WITHDRAWN", changedBy: "FAMILY", actorAttendeeAccountId: "acct-1", rowsChanged: 2 } });
    expect(JSON.stringify(audit)).not.toMatch(/Riley|parent@example|Example Pathfinders/);
  });

  it("restores it with allow", async () => {
    mocks.memberFindMany.mockResolvedValue([{ personId: "p1" }]);
    mocks.memberFindFirst.mockResolvedValue({ id: "m1", personId: "p1", organizationId: "club-a", clubYear: "2026-27", directContact: "WITHDRAWN", organization: { name: "X" }, person: { firstName: "Riley" } });
    mocks.memberUpdateMany.mockResolvedValue({ count: 1 });
    expect((await setFamilyDirectContact({ accountId: "acct-1", verifiedEmail: "parent@example.org", memberId: "m1", allow: true }, NOW)).directContact).toBe("AGREED");
  });

  it("removes consent after a carry-forward or a transfer, when this year's row has no submission", async () => {
    mocks.memberFindMany.mockResolvedValue([{ personId: "p1" }]);
    mocks.memberFindFirst.mockResolvedValue({ id: "m-new", personId: "p1", organizationId: "club-b", clubYear: "2026-27", directContact: "AGREED", organization: { name: "New Club" }, person: { firstName: "Riley" } });
    mocks.memberUpdateMany.mockResolvedValue({ count: 1 });
    const result = await setFamilyDirectContact({ accountId: "acct-1", verifiedEmail: "parent@example.org", memberId: "m-new", allow: false }, NOW);
    expect(result).toMatchObject({ memberId: "m-new", directContact: "WITHDRAWN" });
    // The row itself is looked up by person and year, never by a submission on it.
    expect(JSON.stringify(mocks.memberFindFirst.mock.calls[0]![0].where)).not.toContain("clubFormSubmissions");
    expect(mocks.memberFindFirst.mock.calls[0]![0].where).toMatchObject({ id: "m-new", personId: { in: ["p1"] }, clubYear: "2026-27", status: "ACTIVE", attendeeType: "YOUTH" });
  });

  it("still treats another family's child as not found when this email has no application for that person", async () => {
    mocks.memberFindMany.mockResolvedValue([{ personId: "p-other" }]);
    mocks.memberFindFirst.mockResolvedValue(null);
    await expect(setFamilyDirectContact({ accountId: "acct-2", verifiedEmail: "other@example.org", memberId: "m-new", allow: false }, NOW)).rejects.toBeInstanceOf(FamilyContactError);
    expect(mocks.memberFindFirst.mock.calls[0]![0].where.personId).toEqual({ in: ["p-other"] });
    mocks.memberFindMany.mockResolvedValue([]);
    await expect(setFamilyDirectContact({ accountId: "acct-3", verifiedEmail: "none@example.org", memberId: "m-new", allow: false }, NOW)).rejects.toBeInstanceOf(FamilyContactError);
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("treats another family's child, or an account with no email, as not found and writes nothing", async () => {
    mocks.memberFindMany.mockResolvedValue([{ personId: "p-other" }]);
    mocks.memberFindFirst.mockResolvedValue(null);
    await expect(setFamilyDirectContact({ accountId: "acct-2", verifiedEmail: "other@example.org", memberId: "m1", allow: false }, NOW)).rejects.toBeInstanceOf(FamilyContactError);
    await expect(setFamilyDirectContact({ accountId: "acct-2", verifiedEmail: null, memberId: "m1", allow: false }, NOW)).rejects.toBeInstanceOf(FamilyContactError);
    expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    // The lookup is scoped to the account's own email, never to an id alone.
    expect(JSON.stringify(mocks.memberFindMany.mock.calls[0]![0].where)).toContain("other@example.org");
    expect(mocks.memberFindFirst.mock.calls[0]![0].where.personId).toEqual({ in: ["p-other"] });
  });

  describe("an account that also holds a role in the child's club", () => {
    const row = { id: "m1", personId: "p1", organizationId: "club-a", clubYear: "2026-27", directContact: "AGREED", organization: { name: "Example Pathfinders" }, person: { firstName: "Riley" } };
    const leads = () => mocks.listDirectedClubs.mockResolvedValue([{ organizationId: "club-a", name: "Example Pathfinders", role: "DEPUTY" }]);

    it("is not offered the child when its email matches only through the application link", async () => {
      leads();
      mocks.memberFindMany.mockResolvedValueOnce([{ personId: "p1" }]).mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
      expect(await listFamilyChildren(PARENT, NOW)).toEqual([]);
      expect(mocks.listDirectedClubs).toHaveBeenCalledWith("acct-1", NOW);
    });

    it("cannot change the child, which is the same plain not found, and writes nothing", async () => {
      leads();
      mocks.memberFindMany.mockResolvedValueOnce([{ personId: "p1" }]).mockResolvedValueOnce([]);
      mocks.memberFindFirst.mockResolvedValue(row);
      await expect(setFamilyDirectContact({ accountId: "acct-1", verifiedEmail: "parent@example.org", memberId: "m1", allow: false }, NOW)).rejects.toMatchObject({ code: "NOT_FOUND", message: "That child could not be found." });
      expect(mocks.memberUpdateMany).not.toHaveBeenCalled();
      expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    });

    it("still sees and can change the child when the roster records its email as a guardian or parent", async () => {
      leads();
      mocks.memberFindMany.mockResolvedValueOnce([{ personId: "p1" }]).mockResolvedValueOnce([row]).mockResolvedValueOnce([{ personId: "p1" }]);
      expect(await listFamilyChildren(PARENT, NOW)).toEqual([{ memberId: "m1", firstName: "Riley", club: "Example Pathfinders", directContact: "AGREED" }]);
      const where = JSON.stringify(mocks.memberFindMany.mock.calls[2]![0].where);
      expect(where).toContain("guardians");
      expect(where).toContain("parents");
      expect(where).toContain("insensitive");
      mocks.memberFindMany.mockReset();
      mocks.memberFindMany.mockResolvedValueOnce([{ personId: "p1" }]).mockResolvedValueOnce([{ personId: "p1" }]);
      mocks.memberFindFirst.mockResolvedValue(row);
      mocks.memberUpdateMany.mockResolvedValue({ count: 1 });
      expect((await setFamilyDirectContact({ accountId: "acct-1", verifiedEmail: "parent@example.org", memberId: "m1", allow: false }, NOW)).directContact).toBe("WITHDRAWN");
    });

    it("applies only to the club the account holds a role in", async () => {
      leads();
      mocks.memberFindMany.mockResolvedValueOnce([{ personId: "p1" }]).mockResolvedValueOnce([{ ...row, id: "m2", organizationId: "club-b" }]);
      expect(await listFamilyChildren(PARENT, NOW)).toHaveLength(1);
      expect(mocks.memberFindMany).toHaveBeenCalledTimes(2);
    });
  });
});
