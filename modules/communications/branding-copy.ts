import { NEUTRAL_ORGANIZATION_NAME, type Branding } from "@/modules/system-admin/branding-domain";

/**
 * Words for emails built from the organization's branding (#2026). Pure, so a message, a preview and a test agree.
 * Nothing here names an organization: with no short name stored, the wording is generic.
 */
type NameParts = Pick<Branding, "shortName">;

const isNeutral = (branding: NameParts) => branding.shortName === NEUTRAL_ORGANIZATION_NAME;

/** The stand-in for a contact when an event has no support, reply-to or sender address: "the IMSDA event office". */
export function eventOfficeLabel(branding: NameParts) {
  return isNeutral(branding) ? "the event office" : `${conferenceRef(branding)} event office`;
}

/** The display name on a staff copy of a registration notice: "IMSDA event team". */
export function eventTeamName(branding: NameParts) {
  return isNeutral(branding) ? "Event team" : `${branding.shortName} event team`;
}

/** The conference-side party named in an invitation sentence: "The Iowa-Missouri Conference", else the organization name. */
export function organizationInviteName(branding: Pick<Branding, "organizationName">) {
  return branding.organizationName;
}

/** "IMSDA staff" in "staff will never ask for this code"; "Our staff" when no short name is stored. */
export function staffLabel(branding: NameParts) {
  return isNeutral(branding) ? "Our staff" : `${branding.shortName} staff`;
}

/**
 * How a sentence refers to the organization: "the Iowa-Missouri Conference" from the short name, "The ..." at the start of a
 * sentence. A short name that already starts with "The" is not given a second article; with no short name stored the
 * wording is generic ("the conference").
 */
export function conferenceRef(branding: NameParts, options: { capital?: boolean } = {}) {
  const name = isNeutral(branding) ? "conference" : branding.shortName.trim();
  const body = /^the\s/i.test(name) ? name.replace(/^the\s+/i, "") : name;
  return `${options.capital ? "The" : "the"} ${body}`;
}

/** "a" or "an" before a name, by its first letter ("an Events app", "a Camp app"). */
export function withArticle(name: string) {
  return `${/^[aeiou]/i.test(name.trim()) ? "an" : "a"} ${name}`;
}
