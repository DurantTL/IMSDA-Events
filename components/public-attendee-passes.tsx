"use client";

import { useUi } from "@/components/i18n/shared-words";
import { KeyRound, QrCode, ShieldCheck } from "lucide-react";
import { WalletPassLinks } from "@/components/wallet-pass-links";
import type { WalletProviderSlug } from "@/modules/wallet/domain";

type PublicAttendeePassesProps = {
  token: string;
  confirmationCode: string;
  attendees: Array<{ id: string; name: string }>;
  walletProviders?: WalletProviderSlug[];
};

export function PublicAttendeePasses({
  token,
  confirmationCode,
  attendees,
  walletProviders = [],
}: PublicAttendeePassesProps) {
  const { w, lang, translated } = useUi();
  if (attendees.length === 0) return null;

  return (
    <section className="public-manage-card public-attendee-pass-section">
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow">{w("Event-day arrival")}</p>
        <h2>{w("Your attendee passes")}</h2>
        <p>{w("Show the matching QR pass to event staff. Staff will review the attendee before confirming check-in.")}</p>
      </div>

      <div className="public-attendee-pass-grid">
        {attendees.map((attendee, index) => {
          const qrPath = `/api/public/manage/${encodeURIComponent(token)}/attendee-passes/${encodeURIComponent(attendee.id)}/qr`;
          const descriptionId = `attendee-pass-description-${index}`;
          return (
            <article className="public-attendee-pass" key={attendee.id}>
              <div className="public-attendee-pass-heading">
                <span><QrCode size={19} aria-hidden="true" /></span>
                <div>
                  <small>{w("Attendee {number}", { number: index + 1 })}</small>
                  <strong translate="no">{attendee.name}</strong>
                </div>
              </div>
              {/* Private, dynamic QR images must bypass the optimizing image cache. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                alt={w("QR event pass for {name}", { name: attendee.name })}
                aria-describedby={descriptionId}
                height={280}
                loading="lazy"
                src={qrPath}
                width={280}
              />
              <p id={descriptionId}>
                <ShieldCheck size={15} aria-hidden="true" />
                <span lang={lang()}>This signed QR contains no name, email, phone number, or payment details.</span>
              </p>
              <div lang={translated ? "en" : undefined} style={{ display: "contents" }}><WalletPassLinks
                attendeeName={attendee.name}
                basePath={`/api/public/manage/${encodeURIComponent(token)}/attendee-passes/${encodeURIComponent(attendee.id)}/wallet`}
                providers={walletProviders}
              /></div>
            </article>
          );
        })}
      </div>

      <div className="public-attendee-pass-fallback">
        <KeyRound size={18} aria-hidden="true" />
        <div>
          <strong>{w("QR unavailable?")}</strong>
          <p>
            {w("Staff can find everyone on this registration with confirmation code")}{" "}
            <span translate="no">{confirmationCode}</span>.
          </p>
        </div>
      </div>
    </section>
  );
}

