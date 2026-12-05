import { Link2Off } from "lucide-react";
import { BrandLink } from "@/components/brand-link";

/** The one answer for every club payment link that cannot be used (#2094): nothing says why. */
export default function ClubChargeLinkUnavailable() {
  return (
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
        </div>
      </header>
      <section className="public-registration-not-found">
        <span><Link2Off size={32} aria-hidden="true" /></span>
        <p className="public-registration-eyebrow">Private link unavailable</p>
        <h1>This payment link is no longer active</h1>
        <p>The link may have been replaced or cancelled. Ask the club that sent it for a new one.</p>
      </section>
    </main>
  );
}
