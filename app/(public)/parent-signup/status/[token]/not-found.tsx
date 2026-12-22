import { Link2Off } from "lucide-react";
import { BrandLink } from "@/components/brand-link";

/** One answer for every parent sign-up link that cannot be used (#485): nothing says why. */
export default function ParentSignupStatusUnavailable() {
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
        <h1>This sign-up link is no longer active</h1>
        <p>Ask your club&apos;s director for the current link.</p>
      </section>
    </main>
  );
}
