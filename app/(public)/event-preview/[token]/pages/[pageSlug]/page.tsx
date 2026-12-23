import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicEventWebsitePageView } from "@/components/public-event-website-page-view";
import { getAutoEventInfoCards } from "@/modules/event-info-cards/repository";
import { findPreviewLinkByToken } from "@/modules/events/preview-link-repository";
import { getEventPreviewLanding, getEventPreviewWebsitePage } from "@/modules/events/public-repository";
import { getPublishedHubContent } from "@/modules/site-content/hub-content";
import { loadBranding } from "@/modules/system-admin/branding";
import { brandingContactLink } from "@/modules/system-admin/branding-domain";
import styles from "../../event-preview.module.css";

/** An extra page of an event website on a preview link (#2312), drafts included. Never cached, never indexed. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Event page preview",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default async function EventPreviewExtraPage({ params }: { params: Promise<{ token: string; pageSlug: string }> }) {
  const { token, pageSlug } = await params;
  const link = await findPreviewLinkByToken(token);
  if (!link) notFound();
  const [landing, page] = await Promise.all([getEventPreviewLanding(link.eventId), getEventPreviewWebsitePage(link.eventId, pageSlug)]);
  if (!landing || !page) notFound();
  const hubContent = await getPublishedHubContent();
  const autoCards = landing.event.audience === "CLUB" ? await getAutoEventInfoCards(landing.event.slug) : null;
  const base = `/event-preview/${encodeURIComponent(token)}`;
  const assetBase = `/api/public/event-preview/${encodeURIComponent(token)}/assets`;
  const draftTitles = page.sections.filter((section) => !section.isPublished).map((section) => section.title);
  const contact = brandingContactLink(await loadBranding());
  return (
    <PublicEventWebsitePageView
      contact={contact}
      landing={landing}
      page={page}
      hubContent={hubContent}
      autoCards={autoCards}
      assetUrl={(assetId) => `${assetBase}/${encodeURIComponent(assetId)}`}
      eventHref={base}
      pageHref={(slug) => `${base}/pages/${encodeURIComponent(slug)}`}
      banner={(
        <p className={styles.banner} role="status">
          <strong>Preview</strong> — includes changes that are not published yet.
          {!page.isPublished && <> This page is not published.</>}
          {!landing.website?.isEnabled && <> The event website is off, so visitors can&apos;t open this page.</>}
          {draftTitles.length > 0 && <> Not published yet: {draftTitles.join(", ")}.</>}
        </p>
      )}
    />
  );
}
