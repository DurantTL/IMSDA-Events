import { NEUTRAL_ORGANIZATION_NAME, withThe, type Branding } from "@/modules/system-admin/branding-domain";

/**
 * Words for emails built from the organization's branding (#2026). Pure, so a message, a preview and a test agree.
 * Nothing here names an organization: with no short name stored, the wording is generic.
 */
type NameParts = Pick<Branding, "shortName">;

const isNeutral = (branding: NameParts) => branding.shortName === NEUTRAL_ORGANIZATION_NAME;

/** The stand-in for a contact when an event has no support, reply-to or sender address: "the IMSDA event office". */
export function eventOfficeLabel(branding: NameParts) {
  return isNeutral(branding) ? "the event office" : `${conferenceModifier(branding)} event office`;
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
 * How a sentence refers to the organization as a noun ("X has invited you", "at X"): "the Iowa-Missouri Conference" for a
 * name that ends like a body, the bare name for a brand ("IMSDA", "IMSDA Events", "Riverside"), and "The ..." with a capital
 * at the start of a sentence. A name that already starts with "the" is not given a second article. With no short name stored
 * the wording is generic ("the conference").
 */
export function conferenceRef(branding: NameParts, options: { capital?: boolean } = {}) {
  const ref = isNeutral(branding) ? "the conference" : withThe(branding.shortName.trim()).replace(/^the\s+/i, "the ");
  return options.capital ? ref.charAt(0).toUpperCase() + ref.slice(1) : ref;
}

/** The bare modifier before a role ("IMSDA" in "an IMSDA system administrator", "conference" when no short name is stored). */
export function conferenceAdjective(branding: NameParts) {
  const name = isNeutral(branding) ? "conference" : branding.shortName.trim();
  return name.replace(/^the\s+/i, "");
}

/** The organization as a modifier ("the IMSDA youth department", "the Grace Church event office"): always with "the". */
export function conferenceModifier(branding: NameParts) {
  return `the ${conferenceAdjective(branding)}`;
}

/** "a" or "an" before a name, by its first sound ("an Events app", "a Camp app", "a Union app"). */
export function withArticle(name: string) {
  const text = name.trim();
  // A vowel letter said as a consonant ("Union", "Unity", "Use", "Europe", "One") takes "a".
  const consonantSound = /^(uni|use|usu|uti|eu|ew|one|once)/i.test(text);
  return `${/^[aeiou]/i.test(text) && !consonantSound ? "an" : "a"} ${name}`;
}
