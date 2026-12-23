import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { publicEventAssetUrl } from "@/components/event-content-blocks";
import { PublicEventWebsitePageView } from "@/components/public-event-website-page-view";
import { getAutoEventInfoCards } from "@/modules/event-info-cards/repository";
import { eventExtraPageMetadata } from "@/modules/events/event-page-metadata";
import { hubContentWithMainSiteLinks, landingWithMainSiteLinks } from "@/modules/events/event-site-links";
import { loadEventSite } from "@/modules/events/event-site-page";
import { eventCanonicalUrl } from "@/modules/events/event-site-repository";
import { getPublicEventWebsitePage } from "@/modules/events/public-repository";
import { getPublishedHubContent } from "@/modules/site-content/hub-content";
import { loadBranding } from "@/modules/system-admin/branding";
import { brandingContactLink } from "@/modules/system-admin/branding-domain";

/** An extra page on the event website's own address (#2330). `proxy.ts` rewrites that address's `/pages/<page>` here. */

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ address: string; pageSlug: string }> };

async function load({ params }: Props) {
  const { address, pageSlug } = await params;
  const site = await loadEventSite(address);
  const page = await getPublicEventWebsitePage(site.landing.event.slug, pageSlug);
  if (!page) notFound();
  return { ...site, page, pageSlug };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { landing, page, pageSlug } = await load(props);
  const url = await eventCanonicalUrl(landing.event.slug, pageSlug);
  return eventExtraPageMetadata(landing.event, page.title, url, (await loadBranding()).productName);
}

export default async function EventSiteExtraPage(props: Props) {
  const { landing, main, page } = await load(props);
  const { slug } = landing.event;
  return (
    <PublicEventWebsitePageView
      contact={brandingContactLink(await loadBranding())}
      landing={landingWithMainSiteLinks(landing, main)}
      page={page}
      hubContent={hubContentWithMainSiteLinks(await getPublishedHubContent(), main)}
      autoCards={landing.event.audience === "CLUB" ? await getAutoEventInfoCards(slug) : null}
      assetUrl={(assetId) => publicEventAssetUrl(slug, assetId)}
      eventHref="/"
      pageHref={(pageSlug) => `/pages/${encodeURIComponent(pageSlug)}`}
      mainOrigin={main}
    />
  );
}
