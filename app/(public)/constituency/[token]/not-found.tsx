import { BrandLink } from "@/components/brand-link";

/** Every link that cannot be used (unknown, replaced, turned off or expired) gets this same page, so it says nothing about which. */
export default function ConstituencyLinkNotFound() {
  return (
    <main className="public-registration-page public-manage-page">
      <header className="public-registration-header">
        <div className="public-registration-header-inner">
          <BrandLink className="public-registration-brand public-event-brand-link" wordmark />
        </div>
      </header>
      <section className="public-registration-not-found">
        <p className="public-registration-eyebrow">Link not available</p>
        <h1>This link does not work</h1>
        <p>It may have been replaced, turned off or expired. Ask the conference secretary&apos;s office for a new link.</p>
      </section>
    </main>
  );
}
