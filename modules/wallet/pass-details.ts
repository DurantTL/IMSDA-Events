/** What a wallet pass shows (#267). Only the event and the attendee's name; the barcode is the existing signed check-in code. */
export type WalletPassDetails = {
  organizationName: string;
  attendeeId: string;
  attendeeName: string;
  eventId: string;
  eventName: string;
  location: string | null;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  /** The signed, PII-free check-in code, and when it stops working. */
  token: string;
  expiresAt: Date;
};

export function passDateLabel(details: Pick<WalletPassDetails, "startsAt" | "endsAt" | "timezone">) {
  const format = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: details.timezone });
  return format.formatRange(details.startsAt, details.endsAt);
}
