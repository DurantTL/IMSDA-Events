import Link from "next/link";
import type { ReactNode } from "react";
import { EventContentBlocks, EventHeroBanner, isEventBlockKind } from "@/components/event-content-blocks";
import { EventEmbedFullLoad } from "@/components/event-embed-full-load";
import { EventInfoCards } from "@/components/event-info-cards";
import {
  EventPageFooter,
  EventProseSection,
  EventResourcesSection,
  eventPageShape,
  eventWebsiteNavigation,
} from "@/components/event-page-parts";
import { EventWebsiteFooter } from "@/components/event-website-footer";
import { EventWebsiteHeader } from "@/components/event-website-header";
import { PublicSiteBar } from "@/components/public-site-bar";
import { RegistrationBannerStrip } from "@/components/registration-branding";
import { resizedRegistrationBrandingImages } from "@/components/registration-branding-urls";
import { RegistrationThemeScope } from "@/components/registration-theme-scope";
import { SiteNoticesView } from "@/components/site-notices-view";
import { TranslateHint } from "@/components/translate-hint";
import homeStyles from "@/components/public-home-page.module.css";
import { calendarDateIn } from "@/modules/calendar/domain";
import type { getAutoEventInfoCards } from "@/modules/event-info-cards/repository";
import { sanitizedHtmlBySection } from "@/modules/events/content-html";
import type { EventContentSectionRecord } from "@/modules/events/content-repository";
import { isInfoCardKind, parseBlockData } from "@/modules/events/content-schemas";
import type { PublicEventLanding } from "@/modules/events/public-repository";
import type { getPublishedHubContent } from "@/modules/site-content/hub-content";
import { activeNotices } from "@/modules/site-content/hub-content-domain";
import { registrationThemeStyle, resolveRegistrationBranding, resolveRegistrationTheme } from "@/modules/registration-themes/resolve";
import styles from "@/app/(public)/events/[eventSlug]/event-page.module.css";

type Group = { type: "prose" | "resources" | "cards" | "blocks"; sections: EventContentSectionRecord[] };

/** Staff order is kept on an extra page; neighbours of one sort are drawn together so they space as on the event page. */
function groupInOrder(sections: EventContentSectionRecord[]): Group[] {
  return sections.reduce<Group[]>((groups, section) => {
    const type: Group["type"] | null = section.kind === "RICH_TEXT"
      ? (section.body.trim() ? "prose" : null)
      : section.kind === "RESOURCE_LINKS"
        ? (section.links.length > 0 ? "resources" : null)
        : isInfoCardKind(section.kind) ? "cards" : isEventBlockKind(section.kind) ? "blocks" : null;
    if (!type) return groups;
    const last = groups.at(-1);
    if (last?.type === type) last.sections.push(section);
    else groups.push({ type, sections: [section] });
    return groups;
  }, []);
}

/** An extra page of an event website (#2312), shared by the public address and the private preview. */
export function PublicEventWebsitePageView({
  landing,
  page,
  hubContent,
  autoCards,
  assetUrl,
  eventHref,
  pageHref,
  banner = null,
  contact = null,
  mainOrigin,
}: {
  landing: PublicEventLanding;
  page: { id: string; title: string; sections: EventContentSectionRecord[] };
  hubContent: Awaited<ReturnType<typeof getPublishedHubContent>>;
  autoCards: Awaited<ReturnType<typeof getAutoEventInfoCards>>;
  assetUrl: (assetId: string) => string;
  /** The event page's address. */
  eventHref: string;
  pageHref: (pageSlug: string) => string;
  banner?: ReactNode;
  /** The "Contact <organization>" link from the stored branding (#2026); null hides it. */
  contact?: { href: string; label: string } | null;
  /** Set on the event website's own address (#2330): links to this site's other pages go there. */
  mainOrigin?: string;
}) {
  const website = landing.website;
  const branding = website ? resizedRegistrationBrandingImages(resolveRegistrationBranding(website.theme), assetUrl) : undefined;
  const hero = page.sections.find((section) => section.kind === "HERO");
  const heroShown = Boolean(hero && parseBlockData("HERO", hero.data));
  const { showPaths } = eventPageShape(landing, autoCards);
  const groups = groupInOrder(page.sections.filter((section) => section.kind !== "HERO"));
  const navigation = eventWebsiteNavigation(landing, autoCards, { pageHref, base: eventHref, currentPageId: page.id });
  // The page's title band, joined to the header photo when there is one (#2322).
  const titleBand = (
    <div className={styles.titleBand}>
      <p>{landing.event.name}</p>
      <h1 className={styles.pageTitle}>{page.title}</h1>
    </div>
  );

  const content = (
    <main className={`public-registration-page public-event-page ${homeStyles.page} ${styles.eventPage}${website ? ` ${styles.website}` : ""}`}>
      {website
        ? (
          <EventWebsiteHeader
            eventName={landing.event.name}
            homeHref={eventHref}
            logo={branding?.logo}
            menu={navigation.links}
            register={navigation.register}
            mainOrigin={mainOrigin}
          />
        )
        : <PublicSiteBar current="events" currentKind="location" />}
      <SiteNoticesView notices={activeNotices(hubContent, calendarDateIn(new Date()))} />
      <TranslateHint />
      {banner}
      <div className="public-event-container">
        {!website && <Link className={styles.backLink} href={eventHref}>Back to {landing.event.name}</Link>}
        {hero && heroShown
          ? <EventHeroBanner section={hero} assetUrl={assetUrl} registerHref={`${eventHref}${showPaths ? "#registration-options" : "#event-status-title"}`} />
          : website
            ? (
              <div className={styles.heroCard}>
                {branding?.hero && <div className={styles.websitePhoto}><RegistrationBannerStrip /></div>}
                {titleBand}
              </div>
            )
            : <h1 className={styles.pageTitle}>{page.title}</h1>}
        {groups.length === 0 && !heroShown && <p>Nothing has been added to this page yet.</p>}
        <div className={styles.pageSections}>
          {groups.map((group) => {
            const key = group.sections[0]!.id;
            if (group.type === "cards") {
              return <EventInfoCards key={key} sections={group.sections} eventSlug={landing.event.slug} assetHref={assetUrl} placement="page" />;
            }
            if (group.type === "blocks") {
              return (
                <EventContentBlocks
                  key={key}
                  sections={group.sections}
                  placement="page"
                  assetUrl={assetUrl}
                  event={landing.event}
                  nowMs={landing.renderedAtMs}
                  sanitizedHtml={sanitizedHtmlBySection(group.sections)}
                />
              );
            }
            return group.sections.map((section) => (group.type === "prose"
              ? <EventProseSection key={section.id} section={section} headingId={`public-event-information-${section.id}`} />
              : <EventResourcesSection key={section.id} section={section} headingId={`public-event-resources-${section.id}`} assetUrl={assetUrl} />));
          })}
        </div>
        {page.sections.some((section) => section.kind === "EMBED") && <EventEmbedFullLoad />}
        {!website && <EventPageFooter hubContent={hubContent} />}
      </div>
      {website && <EventWebsiteFooter event={landing.event} detailsUrl={landing.links.detailsUrl} links={navigation.links} register={navigation.register} contact={contact} hubContent={hubContent} mainOrigin={mainOrigin} />}
    </main>
  );
  return (
    <RegistrationThemeScope
      style={website ? registrationThemeStyle(resolveRegistrationTheme(website.theme)) : undefined}
      images={branding?.hero ? { hero: branding.hero } : null}
    >
      {content}
    </RegistrationThemeScope>
  );
}
