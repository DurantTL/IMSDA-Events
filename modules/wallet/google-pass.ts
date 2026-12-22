import { createSign } from "node:crypto";
import { passDateLabel, type WalletPassDetails } from "@/modules/wallet/pass-details";

/**
 * Google Wallet "save" links (#267): one signed token that carries the event and the attendee's ticket, so Google creates
 * them when the person taps Save. No calls to Google from this server.
 */

export type GoogleSigner = { issuerId: string; clientEmail: string; privateKeyPem: string };

const text = (value: string) => ({ defaultValue: { language: "en-US", value } });

export function googleSavePayload(details: WalletPassDetails, issuerId: string) {
  const classId = `${issuerId}.event_${details.eventId}`;
  return {
    eventTicketClasses: [{
      id: classId,
      issuerName: details.organizationName,
      eventName: text(details.eventName),
      reviewStatus: "UNDER_REVIEW",
      hexBackgroundColor: "#003b5c",
    }],
    eventTicketObjects: [{
      id: `${issuerId}.attendee_${details.attendeeId}`,
      classId,
      state: "ACTIVE",
      ticketHolderName: details.attendeeName,
      barcode: { type: "QR_CODE", value: details.token },
      validTimeInterval: { end: { date: details.expiresAt.toISOString() } },
      textModulesData: [{
        id: "when",
        header: "When and where",
        body: [passDateLabel(details), details.location].filter(Boolean).join(", "),
      }],
    }],
  };
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function buildGoogleSaveUrl(details: WalletPassDetails, signer: GoogleSigner, now = new Date()) {
  const body = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iss: signer.clientEmail,
    aud: "google",
    typ: "savetowallet",
    iat: Math.floor(now.getTime() / 1000),
    payload: googleSavePayload(details, signer.issuerId),
  })}`;
  const signature = createSign("RSA-SHA256").update(body).sign(signer.privateKeyPem).toString("base64url");
  return `https://pay.google.com/gp/v/save/${body}.${signature}`;
}
