import { createHash, createSign } from "node:crypto";
import { passDateLabel, type WalletPassDetails } from "@/modules/wallet/pass-details";

/**
 * Google Wallet "save" links (#267): one signed token that carries the event and the attendee's ticket, so Google creates
 * them when the person taps Save. No calls to Google from this server.
 */

export type GoogleSigner = { issuerId: string; clientEmail: string; privateKeyPem: string };

const text = (value: string) => ({ defaultValue: { language: "en-US", value } });

/** Google keeps what it first saved under an ID, so the ID changes whenever what the pass shows changes. */
const version = (...values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("base64url").slice(0, 10);

export function googleSavePayload(details: WalletPassDetails, issuerId: string, location: string | null = details.location, eventName = details.eventName) {
  const classId = `${issuerId}.e_${details.eventId}_${version(details.organizationName, eventName)}`;
  const when = [passDateLabel(details), location].filter(Boolean).join(", ");
  return {
    eventTicketClasses: [{
      id: classId,
      issuerName: details.organizationName,
      eventName: text(eventName),
      reviewStatus: "UNDER_REVIEW",
      hexBackgroundColor: "#003b5c",
    }],
    eventTicketObjects: [{
      id: `${issuerId}.a_${details.attendeeId}_${version(details.attendeeName, when, details.token)}`,
      classId,
      state: "ACTIVE",
      ticketHolderName: details.attendeeName,
      barcode: { type: "QR_CODE", value: details.token },
      validTimeInterval: { end: { date: details.expiresAt.toISOString() } },
      textModulesData: [{ id: "when", header: "When", body: when }],
    }],
  };
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** Google's safe length for the signed part of a save link. */
const SAFE_JWT_LENGTH = 1800;

export function buildGoogleSaveUrl(details: WalletPassDetails, signer: GoogleSigner, now = new Date()) {
  const header = encode({ alg: "RS256", typ: "JWT" });
  const unsigned = (location: string | null, eventName: string) => `${header}.${encode({
    iss: signer.clientEmail,
    aud: "google",
    typ: "savetowallet",
    iat: Math.floor(now.getTime() / 1000),
    payload: googleSavePayload(details, signer.issuerId, location, eventName),
  })}`;
  // A 2048-bit signature is 342 characters, plus the dot. When the link would be too long, the place goes first, then the end of a long event name.
  const fits = (value: string) => value.length + 343 <= SAFE_JWT_LENGTH;
  let location = details.location;
  let eventName = details.eventName;
  let body = unsigned(location, eventName);
  if (!fits(body)) body = unsigned(location = null, eventName);
  while (!fits(body) && eventName.length > 20) body = unsigned(location, eventName = `${eventName.replace(/\u2026$/, "").slice(0, -6).trimEnd()}\u2026`);
  const signature = createSign("RSA-SHA256").update(body).sign(signer.privateKeyPem).toString("base64url");
  return `https://pay.google.com/gp/v/save/${body}.${signature}`;
}
