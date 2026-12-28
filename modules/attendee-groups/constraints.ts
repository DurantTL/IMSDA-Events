/**
 * Eligibility and keep-together / keep-apart evaluation (#89). Pure: the repository loads the facts and applies these
 * both when someone is added and when it lists what is currently broken.
 */

/** `WOULD_LIKE` is a soft preference: it never blocks and is never a broken rule. */
export type RuleKind = "KEEP_TOGETHER" | "KEEP_APART" | "WOULD_LIKE";

export type Eligibility = { eligibleAttendeeTypeIds: readonly string[]; minimumAge: number | null; maximumAge: number | null };
/** `age` is the age on the event's first day, or null when the registration says nothing about it. */
export type AttendeeFacts = { attendeeTypeDefinitionId: string | null; age: number | null };

export const hasAgeLimit = (rules: Pick<Eligibility, "minimumAge" | "maximumAge">) => rules.minimumAge !== null || rules.maximumAge !== null;
export const hasEligibility = (rules: Eligibility) => rules.eligibleAttendeeTypeIds.length > 0 || hasAgeLimit(rules);

export function ageRangeText({ minimumAge, maximumAge }: Pick<Eligibility, "minimumAge" | "maximumAge">) {
  if (minimumAge !== null && maximumAge !== null) return `${minimumAge} to ${maximumAge}`;
  if (minimumAge !== null) return `${minimumAge} and up`;
  return `${maximumAge} and under`;
}

/** Why this attendee may not be in a group of this type, or null. A missing type or age is not eligible. */
export function eligibilityProblem(rules: Eligibility, facts: AttendeeFacts): string | null {
  if (rules.eligibleAttendeeTypeIds.length > 0) {
    if (!facts.attendeeTypeDefinitionId) return "No attendee type is recorded, and this group type allows only some types.";
    if (!rules.eligibleAttendeeTypeIds.includes(facts.attendeeTypeDefinitionId)) return "Their attendee type is not allowed in this group type.";
  }
  if (hasAgeLimit(rules)) {
    if (facts.age === null) return `No age is recorded, and this group type is for ages ${ageRangeText(rules)}.`;
    if ((rules.minimumAge !== null && facts.age < rules.minimumAge) || (rules.maximumAge !== null && facts.age > rules.maximumAge)) {
      return `Their age is outside ${ageRangeText(rules)}, the ages for this group type.`;
    }
  }
  return null;
}

/** A rule between two people, by the id that stands for each (merged records share one). */
export type PairRule = { id: string; kind: RuleKind; a: string; b: string };
export type PlacedMember = { person: string; groupId: string };

const partnerOf = (rule: PairRule, person: string) => (rule.a === person ? rule.b : rule.b === person ? rule.a : null);

/**
 * What putting `person` into `groupId` would break, given the other current members of that group type. Keep-apart:
 * the partner is in the target group. Keep-together: the partner is in a different group of the type.
 */
export function conflictsFor(rules: readonly PairRule[], others: readonly PlacedMember[], person: string, groupId: string) {
  const found: Array<{ ruleId: string; kind: RuleKind; partner: string; partnerGroupId: string }> = [];
  for (const rule of rules) {
    if (rule.kind === "WOULD_LIKE") continue;
    const partner = partnerOf(rule, person);
    if (partner === null || partner === person) continue;
    for (const member of others) {
      if (member.person !== partner) continue;
      if (rule.kind === "KEEP_APART" ? member.groupId === groupId : member.groupId !== groupId) {
        found.push({ ruleId: rule.id, kind: rule.kind, partner, partnerGroupId: member.groupId });
      }
    }
  }
  return found;
}

/** Rules broken by the memberships of one group type as they stand, once per rule. */
export function brokenRules(rules: readonly PairRule[], members: readonly PlacedMember[]) {
  const groupsOf = new Map<string, Set<string>>();
  for (const member of members) groupsOf.set(member.person, (groupsOf.get(member.person) ?? new Set()).add(member.groupId));
  return rules.flatMap((rule) => {
    const first = [...(groupsOf.get(rule.a) ?? [])];
    const second = [...(groupsOf.get(rule.b) ?? [])];
    if (rule.kind === "WOULD_LIKE" || first.length === 0 || second.length === 0 || rule.a === rule.b) return [];
    if (rule.kind === "KEEP_APART") {
      const shared = first.filter((groupId) => second.includes(groupId));
      return shared.length > 0 ? [{ rule, groupIds: shared }] : [];
    }
    const all = [...new Set([...first, ...second])];
    return all.length > 1 ? [{ rule, groupIds: all }] : [];
  });
}

/**
 * Preferences not met among one group type's members: both are registered (`registered`), at least one has a group of
 * the type, and no group holds both.
 */
export function unmetPreferences(rules: readonly PairRule[], members: readonly PlacedMember[], registered: ReadonlySet<string>) {
  const groupsOf = new Map<string, Set<string>>();
  for (const member of members) groupsOf.set(member.person, (groupsOf.get(member.person) ?? new Set()).add(member.groupId));
  return rules.flatMap((rule) => {
    if (rule.kind !== "WOULD_LIKE" || rule.a === rule.b || !registered.has(rule.a) || !registered.has(rule.b)) return [];
    const first = [...(groupsOf.get(rule.a) ?? [])];
    const second = [...(groupsOf.get(rule.b) ?? [])];
    if ((first.length === 0 && second.length === 0) || first.some((groupId) => second.includes(groupId))) return [];
    return [{ rule, first, second }];
  });
}

export function unmetPreferenceText(firstName: string, secondName: string, firstGroups: readonly string[], secondGroups: readonly string[]) {
  const where = (name: string, groups: readonly string[]) => (groups.length === 0 ? `${name} has no group of this type` : `${name} is in ${[...groups].sort().join(" and ")}`);
  return `${firstName} would like to be with ${secondName}. ${where(firstName, firstGroups)}; ${where(secondName, secondGroups)}.`;
}
