import type { Metadata } from "next";
import { publicEventAssetUrl } from "@/components/event-content-blocks";
import { PublicEventLandingView } from "@/components/public-event-landing-view";
import { getAutoEventInfoCards } from "@/modules/event-info-cards/repository";
import { publicPhotoTakedownText } from "@/modules/event-photos/access";
import { eventPageMetadata } from "@/modules/events/event-page-metadata";
import { eventCanonicalUrl } from "@/modules/events/event-site-repository";
import { hubContentWithMainSiteLinks, landingWithMainSiteLinks } from "@/modules/events/event-site-links";
import { loadEventSite } from "@/modules/events/event-site-page";
import { loadPublicOnlineSchedule } from "@/modules/online-sessions/attendee-view";
import { getPublishedHubContent } from "@/modules/site-content/hub-content";
import { loadBranding } from "@/modules/system-admin/branding";
import { brandingContactLink } from "@/modules/system-admin/branding-domain";

/** The event page on the event website's own address (#2330). `proxy.ts` rewrites that address's `/` here. */

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ address: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { landing } = await loadEventSite((await params).address);
  const url = await eventCanonicalUrl(landing.event.slug);
  return eventPageMetadata(landing.event, url, (await loadBranding()).productName);
}

export default async function EventSitePage({ params }: Props) {
  const { landing, main } = await loadEventSite((await params).address);
  const { slug } = landing.event;
  const branding = await loadBranding();
  return (
    <PublicEventLandingView
      landing={landingWithMainSiteLinks(landing, main)}
      hubContent={hubContentWithMainSiteLinks(await getPublishedHubContent(), main)}
      autoCards={landing.event.audience === "CLUB" ? await getAutoEventInfoCards(slug) : null}
      onlineSchedule={await loadPublicOnlineSchedule(slug)}
      contact={brandingContactLink(branding)}
      photoTakedownText={await publicPhotoTakedownText(slug)}
      assetUrl={(assetId) => publicEventAssetUrl(slug, assetId)}
      pageHref={(pageSlug) => `/pages/${encodeURIComponent(pageSlug)}`}
      canonicalUrl={await eventCanonicalUrl(slug)}
      mainOrigin={main}
    />
  );
}
