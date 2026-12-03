import { ArrowLeft, CircleAlert } from "lucide-react";
import { BrandLink } from "@/components/brand-link";
import { loadBranding } from "@/modules/system-admin/branding";
import { brandingEventsLink } from "@/modules/system-admin/branding-domain";

/**
 * Branded "event not found" page for /register/<slug> when no published event
 * has that slug (#569). It names the slug so a mistyped link is easy to spot.
 */
const SAFE_SLUG = /^[a-z0-9-]{1,80}$/;

export async function PublicEventSlugNotFound({ slug }: { slug: string }) {
  const events = brandingEventsLink(await loadBranding());
  return (
    <main className="public-registration-page public-event-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
        </div>
      </header>
      <section className="public-registration-not-found">
        <span><CircleAlert size={32} aria-hidden="true" /></span>
        <p className="public-registration-eyebrow">Event not found</p>
        <h1>{SAFE_SLUG.test(slug) ? <>We couldn&apos;t find an event called &ldquo;{slug}&rdquo;</> : <>We couldn&apos;t find that event</>}</h1>
        <p>The link may be mistyped or out of date, or registration for this event may not be available yet. Check the link you were given, or browse the list of events.</p>
        <a className="public-event-not-found-link" href={events.href}>
          <ArrowLeft size={16} aria-hidden="true" /> {events.label}
        </a>
      </section>
    </main>
  );
}
