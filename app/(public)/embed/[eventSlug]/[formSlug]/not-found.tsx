import Link from "next/link";
import { BrandLink } from "@/components/brand-link";
import { BrandProductName, BrandShortName } from "@/components/branding-provider";
import { loadBranding } from "@/modules/system-admin/branding";
import { brandingEventsLink } from "@/modules/system-admin/branding-domain";

export default async function EmbeddedRegistrationNotFound() {
  const events = brandingEventsLink(await loadBranding());
  return (
    <main className="public-registration-embed-state">
      <BrandLink target="_top" />
      <p className="public-registration-eyebrow"><BrandProductName /></p>
      <h1>Registration form unavailable</h1>
      <p>This form may have moved or may not be published yet.</p>
      <Link className="primary-button" href={events.href} target="_top">
        {events.external ? <>Browse <BrandShortName /> events</> : events.label}
      </Link>
    </main>
  );
}
