import { NEUTRAL_ORGANIZATION_NAME, type Branding } from "@/modules/system-admin/branding-domain";

/**
 * Words for emails built from the organization's branding (#2026). Pure, so a message, a preview and a test agree.
 * Nothing here names an organization: with no short name stored, the wording is generic.
 */
type NameParts = Pick<Branding, "shortName">;

const isNeutral = (branding: NameParts) => branding.shortName === NEUTRAL_ORGANIZATION_NAME;

/** The stand-in for a contact when an event has no support, reply-to or sender address: "the IMSDA event office". */
export function eventOfficeLabel(branding: NameParts) {
  return isNeutral(branding) ? "the event office" : `the ${branding.shortName} event office`;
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
