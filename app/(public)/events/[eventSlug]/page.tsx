import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PublicEventLandingView } from "@/components/public-event-landing-view";
import { LanguageSwitch } from "@/components/i18n/language-switch";
import { PageLanguage } from "@/components/i18n/page-language";
import { getPageLanguage } from "@/modules/i18n/server";
import { publicEventAssetUrl } from "@/components/event-content-blocks";
import { loadBranding } from "@/modules/system-admin/branding";
import { brandingContactLink } from "@/modules/system-admin/branding-domain";
import { loadPublicOnlineSchedule } from "@/modules/online-sessions/attendee-view";
import { getPublishedHubContent } from "@/modules/site-content/hub-content";
import { getAutoEventInfoCards } from "@/modules/event-info-cards/repository";
import { eventPageMetadata } from "@/modules/events/event-page-metadata";
import { eventSiteBaseDomain } from "@/modules/events/event-site-host";
import { eventCanonicalUrl } from "@/modules/events/event-site-repository";
import { publicPhotoTakedownText } from "@/modules/event-photos/access";
import { getPublicEventLanding, isArchivedPublicEventSlug } from "@/modules/events/public-repository";

export const dynamic = "force-dynamic";

type PublicEventPageProps = {
  params: Promise<{ eventSlug: string }>;
};

export async function generateMetadata({
  params,
}: PublicEventPageProps): Promise<Metadata> {
  const { eventSlug } = await params;
  const [landing, branding] = await Promise.all([getPublicEventLanding(eventSlug), loadBranding()]);
  if (!landing) {
    return {
      title: "Event registration unavailable",
      description: `This ${branding.shortName} event registration page is not available.`,
      robots: { index: false, follow: false },
    };
  }

  // With event website addresses on, an event that has one is known by it (#2330).
  const url = eventSiteBaseDomain() ? await eventCanonicalUrl(eventSlug) : `/events/${encodeURIComponent(eventSlug)}`;
  return eventPageMetadata(landing.event, url, branding.productName);
}

export default async function PublicEventPage({
  params,
}: PublicEventPageProps) {
  const { eventSlug } = await params;
  const landing = await getPublicEventLanding(eventSlug);
  if (!landing) {
    // An archived event goes to the events list with a notice (#1514); a temporary redirect, since unarchiving restores it.
    if (await isArchivedPublicEventSlug(eventSlug)) redirect("/events?ended=1");
    notFound();
  }
  const hubContent = await getPublishedHubContent();
  const contact = brandingContactLink(await loadBranding());
  // Auto-built info cards (#651) are for club events only; every other event's
  // page renders exactly as before, without even reading the card data.
  const autoCards = landing.event.audience === "CLUB"
    ? await getAutoEventInfoCards(eventSlug)
    : null;
  const photoTakedownText = await publicPhotoTakedownText(eventSlug);
  // Online sessions (#86): titles and times only; links are given on the attendee's own registration page.
  const onlineSchedule = await loadPublicOnlineSchedule(eventSlug);
  const { language, offered } = await getPageLanguage();
  const canonicalUrl = eventSiteBaseDomain() ? await eventCanonicalUrl(landing.event.slug) : undefined;
  return (
    <PageLanguage language={language}>
    <PublicEventLandingView
      language={language}
      languageSwitch={<LanguageSwitch offered={offered} />}
      landing={landing}
      hubContent={hubContent}
      autoCards={autoCards}
      onlineSchedule={onlineSchedule}
      contact={contact}
      photoTakedownText={photoTakedownText}
      canonicalUrl={canonicalUrl}
      assetUrl={(assetId) => publicEventAssetUrl(landing.event.slug, assetId)}
    />
    </PageLanguage>
  );
}
