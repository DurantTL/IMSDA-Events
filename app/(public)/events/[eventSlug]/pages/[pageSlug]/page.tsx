import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { publicEventAssetUrl } from "@/components/event-content-blocks";
import { PublicEventWebsitePageView } from "@/components/public-event-website-page-view";
import { getAutoEventInfoCards } from "@/modules/event-info-cards/repository";
import { eventExtraPageMetadata } from "@/modules/events/event-page-metadata";
import { eventSiteBaseDomain } from "@/modules/events/event-site-host";
import { eventCanonicalUrl } from "@/modules/events/event-site-repository";
import {
  getPublicEventLanding,
  getPublicEventWebsitePage,
  isArchivedPublicEventSlug,
} from "@/modules/events/public-repository";
import { eventWebsitePagePath } from "@/modules/events/website-pages";
import { getPublishedHubContent } from "@/modules/site-content/hub-content";
import { loadBranding } from "@/modules/system-admin/branding";
import { brandingContactLink } from "@/modules/system-admin/branding-domain";

export const dynamic = "force-dynamic";

type ExtraPageProps = { params: Promise<{ eventSlug: string; pageSlug: string }> };

/** The event and its page, only when both can be read by a visitor. */
async function load(eventSlug: string, pageSlug: string) {
  const landing = await getPublicEventLanding(eventSlug);
  if (!landing?.website?.isEnabled) return { landing, page: null };
  return { landing, page: await getPublicEventWebsitePage(eventSlug, pageSlug) };
}

export async function generateMetadata({ params }: ExtraPageProps): Promise<Metadata> {
  const { eventSlug, pageSlug } = await params;
  const [{ landing, page }, branding] = await Promise.all([load(eventSlug, pageSlug), loadBranding()]);
  if (!landing || !page) return { title: "Page unavailable", robots: { index: false, follow: false } };
  const url = eventSiteBaseDomain() ? await eventCanonicalUrl(eventSlug, pageSlug) : eventWebsitePagePath(eventSlug, pageSlug);
  return eventExtraPageMetadata(landing.event, page.title, url, branding.productName);
}

export default async function PublicEventExtraPage({ params }: ExtraPageProps) {
  const { eventSlug, pageSlug } = await params;
  const { landing, page } = await load(eventSlug, pageSlug);
  if (!landing) {
    // As on the event page: an archived event goes to the events list with a notice.
    if (await isArchivedPublicEventSlug(eventSlug)) redirect("/events?ended=1");
    notFound();
  }
  if (!page) notFound();
  const hubContent = await getPublishedHubContent();
  const autoCards = landing.event.audience === "CLUB" ? await getAutoEventInfoCards(eventSlug) : null;
  const contact = brandingContactLink(await loadBranding());
  return (
    <PublicEventWebsitePageView
      contact={contact}
      landing={landing}
      page={page}
      hubContent={hubContent}
      autoCards={autoCards}
      assetUrl={(assetId) => publicEventAssetUrl(landing.event.slug, assetId)}
      eventHref={`/events/${encodeURIComponent(landing.event.slug)}`}
      pageHref={(slug) => eventWebsitePagePath(landing.event.slug, slug)}
    />
  );
}
