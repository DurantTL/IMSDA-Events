import "server-only";

import { logError } from "@/lib/logger";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { getPlatformSettings } from "@/modules/system-admin/platform-settings";
import { buildApplePass } from "@/modules/wallet/apple-pass";
import { WALLET_MODULE_KEY, type WalletProviderSlug } from "@/modules/wallet/domain";
import { buildGoogleSaveUrl } from "@/modules/wallet/google-pass";
import type { WalletPassDetails } from "@/modules/wallet/pass-details";
import { readAppleSigner, readGoogleSigner, readyWalletProviders } from "@/modules/wallet/settings";

/**
 * Which wallet buttons an event shows (#267): none unless the event's Wallet passes module is on and the provider's
 * account is set up. The ticket QR, email and name lookup never depend on this.
 */
export async function walletProvidersForEvent(eventId: string): Promise<WalletProviderSlug[]> {
  if (!(await isModuleEnabled(eventId, WALLET_MODULE_KEY))) return [];
  return (await readyWalletProviders()).map((provider) => (provider === "APPLE" ? "apple" : "google"));
}

/** The same for a registration the page has already authorized. A failure hides the buttons rather than the page. */
export async function walletProvidersForRegistration(registrationId: string): Promise<WalletProviderSlug[]> {
  try {
    const registration = await getPrisma().registration.findUnique({ where: { id: registrationId }, select: { eventId: true } });
    return registration ? await walletProvidersForEvent(registration.eventId) : [];
  } catch (error) {
    logError("Wallet pass availability could not be read.", error);
    return [];
  }
}

export type IssuedWalletPass = { kind: "file"; data: Buffer } | { kind: "redirect"; url: string };

/**
 * Builds the pass for one attendee. The caller must already have authorized this person for this attendee and passes the
 * signed check-in code it got from that authorization (`createAuthorizedAttendeePass`, `createAccountAttendeePass`).
 * Null when wallet passes are not offered for the event.
 */
export async function issueWalletPass(
  provider: WalletProviderSlug,
  attendeeId: string,
  pass: { token: string; expiresAt: Date },
): Promise<IssuedWalletPass | null> {
  const attendee = await getPrisma().registrationAttendee.findUnique({
    where: { id: attendeeId },
    select: {
      id: true,
      profileSnapshot: true,
      person: { select: { firstName: true, lastName: true } },
      event: { select: { id: true, name: true, location: true, startsAt: true, endsAt: true, timezone: true } },
    },
  });
  if (!attendee || !(await walletProvidersForEvent(attendee.event.id)).includes(provider)) return null;

  const snapshot = (attendee.profileSnapshot ?? {}) as { firstName?: unknown; lastName?: unknown };
  const part = (value: unknown, fallback: string) => (typeof value === "string" && value.trim() ? value.trim() : fallback);
  const details: WalletPassDetails = {
    organizationName: (await getPlatformSettings()).organizationName,
    attendeeId: attendee.id,
    attendeeName: formatPersonName({ firstName: part(snapshot.firstName, attendee.person.firstName), lastName: part(snapshot.lastName, attendee.person.lastName) }),
    eventId: attendee.event.id,
    eventName: attendee.event.name,
    location: attendee.event.location,
    startsAt: attendee.event.startsAt,
    endsAt: attendee.event.endsAt,
    timezone: attendee.event.timezone,
    token: pass.token,
    expiresAt: pass.expiresAt,
  };

  if (provider === "apple") {
    const signer = await readAppleSigner();
    return signer ? { kind: "file", data: buildApplePass(details, signer) } : null;
  }
  const signer = await readGoogleSigner();
  return signer ? { kind: "redirect", url: buildGoogleSaveUrl(details, signer) } : null;
}
