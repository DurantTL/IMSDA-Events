import { Link2Off } from "lucide-react";
import Link from "next/link";
import { BrandContactLink } from "@/components/brand-contact-link";
import { loadBranding } from "@/modules/system-admin/branding";
import { BrandLink } from "@/components/brand-link";

export default async function PublicManageNotFound() {
  const branding = await loadBranding();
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
        <h1>This registration link is no longer active</h1>
        <p>
          The link may be incomplete, expired, or revoked. Request a new link
          with your confirmation code and registration contact email.
        </p>
        <Link className="primary-button" href="/recover-registration">
          Recover this registration
        </Link>
        <BrandContactLink branding={branding} className="public-event-not-found-link" />
      </section>
    </main>
  );
}
