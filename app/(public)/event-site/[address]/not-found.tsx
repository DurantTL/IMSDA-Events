import { CircleAlert } from "lucide-react";
import Link from "next/link";
import { mainSiteOrigin } from "@/modules/events/event-site-host";

/**
 * A missing page on an event website's own address (#2330). Plain links only: the site-wide 404 counts itself and loads
 * a resized logo, and that address takes neither.
 */
export default function EventSiteNotFound() {
  return (
    <main className="public-registration-page public-event-page">
      <section className="public-registration-not-found">
        <span><CircleAlert size={32} aria-hidden="true" /></span>
        <p className="public-registration-eyebrow">Page not found</p>
        <h1>We couldn&apos;t find that page</h1>
        <p>The link may be out of date, or the address may have been typed incorrectly.</p>
        <div className="public-not-found-links">
          <Link className="public-event-not-found-link" href="/">Back to the event</Link>
          <a className="public-event-not-found-link" href={`${mainSiteOrigin()}/`}>Events home</a>
        </div>
      </section>
    </main>
  );
}
