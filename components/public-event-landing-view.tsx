import { AddToCalendarLink } from "@/components/add-to-calendar-link";
import { CHURCH_BILLED_NOTICE } from "@/modules/club-registrations/per-person-price";
import Link from "next/link";
import {
  ArrowRight,
  ExternalLink,
  Megaphone,
} from "lucide-react";
import { PublicSiteBar } from "@/components/public-site-bar";
import { EventWebsiteFooter } from "@/components/event-website-footer";
import { EventWebsiteHeader } from "@/components/event-website-header";
import { RegistrationBannerStrip } from "@/components/registration-branding";
import { resizedRegistrationBrandingImages } from "@/components/registration-branding-urls";
import { RegistrationThemeScope } from "@/components/registration-theme-scope";
import { eventWebsiteAnchorId } from "@/modules/events/website";
import { eventWebsitePagePath } from "@/modules/events/website-pages";
import {
  EventPageFooter,
  EventProseSection,
  EventResourcesSection,
  eventPageShape,
  eventWebsiteNavigation,
} from "@/components/event-page-parts";
import { registrationThemeStyle, resolveRegistrationBranding, resolveRegistrationTheme } from "@/modules/registration-themes/resolve";
import { PublicMetricsBeacon } from "@/components/public-metrics-beacon";
import { SiteNoticesView } from "@/components/site-notices-view";
import { calendarDateIn } from "@/modules/calendar/domain";
import { formatInTimeZone } from "@/modules/calendar/conference-format";
import { activeNotices } from "@/modules/site-content/hub-content-domain";
import type { getPublishedHubContent } from "@/modules/site-content/hub-content";
import type { getAutoEventInfoCards } from "@/modules/event-info-cards/repository";
import type { PublicEventLanding } from "@/modules/events/public-repository";
import type { PublicOnlineSchedule } from "@/modules/online-sessions/attendee-view";
import { Fragment, type ReactNode } from "react";
import { EventInfoCards } from "@/components/event-info-cards";
import {
  EventContentBlocks,
  EventHeroBanner,
} from "@/components/event-content-blocks";
import { EventRefundPolicy } from "@/components/event-refund-policy";
import { EventEmbedFullLoad } from "@/components/event-embed-full-load";
import { sanitizedHtmlBySection } from "@/modules/events/content-html";
import { ClubDirectorSignInNotice } from "@/components/club-director-sign-in-notice";
import { EventCardTransition } from "@/components/event-card-transition";
import { eventViewTransitionName } from "@/modules/events/view-transition";
import { EventWhenWhere } from "@/components/event-when-where";
import { eventLine } from "@/modules/i18n/event-words";
import { uiWordsFor } from "@/modules/i18n/ui-words";
import type { Language } from "@/modules/i18n/translate";
import { uiWord } from "@/lib/ui-words";
import { TranslateHint } from "@/components/translate-hint";
import { AutoEventHeader, AutoEventInfoCards } from "@/components/auto-event-info-cards";
import { parseBlockData } from "@/modules/events/content-schemas";
import { getServerEnv } from "@/lib/env";
import { mainSiteHref } from "@/modules/events/event-site-links";
import { directionsTargets } from "@/modules/events/directions";
import { announcementBodyForDisplay } from "@/modules/communications/message-file-rules";
import homeStyles from "@/components/public-home-page.module.css";
import { BrandShortName } from "@/components/branding-provider";
import { websiteHost } from "@/modules/system-admin/branding-domain";
import styles from "@/app/(public)/events/[eventSlug]/event-page.module.css";

type HubContent = Awaited<ReturnType<typeof getPublishedHubContent>>;

/**
 * The event landing page, shared by the public page and the private preview (#1514). It draws what it is given: the public
 * page passes the published sections, the preview passes every section and a banner saying so.
 */
export function PublicEventLandingView({
  landing,
  hubContent,
  autoCards,
  assetUrl,
  contact = null,
  preview = false,
  banner = null,
  pageHref = (pageSlug) => eventWebsitePagePath(landing.event.slug, pageSlug),
  photoTakedownText = null,
  onlineSchedule = null,
  canonicalUrl,
  mainOrigin,
  language = "en",
  languageSwitch = null,
}: {
  landing: PublicEventLanding;
  hubContent: HubContent;
  autoCards: Awaited<ReturnType<typeof getAutoEventInfoCards>>;
  /** Where a block's picture or a tile's file is served from. */
  assetUrl: (assetId: string) => string;
  /** The "Contact <organization>" link from the stored branding (#2026); null hides it. */
  contact?: { href: string; label: string } | null;
  /** A preview counts no page view and offers no share link. */
  preview?: boolean;
  banner?: ReactNode;
  /** Where an extra page of the event website is (#2312); the preview gives its own addresses. */
  pageHref?: (pageSlug: string) => string;
  /** Where to ask for an event photo to be removed (#314); null when the event has no photos. */
  photoTakedownText?: string | null;
  /** Online sessions (#86): format, titles and times only. Never a link, provider, fallback or recording. */
  onlineSchedule?: PublicOnlineSchedule | null;
  /** The one address the event is shared by (#2330); unset, the main site's `/events/<slug>`. */
  canonicalUrl?: string;
  /** Set on the event website's own address (#2330): links to this site's other pages go there, and nothing is counted. */
  mainOrigin?: string;
  /** Only the public event page passes these (#2057); the preview and the event website stay English. */
  language?: Language;
  languageSwitch?: ReactNode;
}) {
  const words = uiWordsFor(language);
  const w = (english: string, values?: Record<string, string | number>) => uiWord(words, english, values);
  // Staff-written and legal or payment wording stays as written; on a translated page it says it is English.
  const english = words ? "en" : undefined;
  const marked = (node: ReactNode) => (words ? <div lang="en" style={{ display: "contents" }}>{node}</div> : node);
  /** A sentence that stays English inside a translated one. */
  const keep = (text: string) => (words ? <span lang="en">{text}</span> : text);
  /** A server line with a date or number in it, translated when known. */
  const line = (text: string) => {
    const translated = eventLine(language, words, text);
    return translated ?? <span lang="en">{text}</span>;
  };
  // Directions come from the typed place only (#1213). The share link is the canonical address built from the saved
  // slug, never the route param or the visitor's own URL, and only for an event others can open (#1214).
  const directions = directionsTargets({ location: landing.event.location, sites: landing.event.sites });
  const shareUrl = !preview && landing.event.isPublished && !landing.event.archivedAt
    ? canonicalUrl ?? new URL(`/events/${encodeURIComponent(landing.event.slug)}`, getServerEnv().APP_BASE_URL).toString()
    : null;
  const whereProps = { directions, shareUrl, shareTitle: landing.event.name };

  // Resources sit above the fold, the way the tiles do on the current page;
  // prose reads below the registration options.
  const resourceSections = landing.contentSections.filter(
    (section) => section.kind === "RESOURCE_LINKS" && section.links.length > 0,
  );
  const proseSections = landing.contentSections.filter(
    (section) => section.kind === "RICH_TEXT" && section.body.trim().length > 0,
  );
  const heroSection = landing.contentSections.find((section) => section.kind === "HERO");
  // The banner only counts when it can draw: invalid banner data renders nothing, so the page keeps its own h1 then.
  const bannerShown = Boolean(heroSection && parseBlockData("HERO", heroSection.data));
  const sameName = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();
  // The card on the homepage and calendar morphs into exactly one header element: the banner, else the header below (#1208).
  const cardTransitionName = eventViewTransitionName(landing.event.slug);

  const { lifecycle } = landing;
  const { hideSidebarHelp, pathCount, showPaths, helpShown: helpForForms } = eventPageShape(landing, autoCards);
  // One path: the status block's button goes straight to it and its card has no second button. Several: the button
  // jumps to the list and each card has its own, because choosing the right one is the point.
  const soleHref = pathCount === 1
    ? (landing.forms[0]?.href ?? landing.generalLink?.href ?? landing.groupRegistration?.href ?? null)
    : null;
  const helpShown = helpForForms || Boolean(photoTakedownText);
  // The event website (#2288): the event's own header, menu, colors, fonts, logo and header photo. Everything comes from
  // the published registration look and a validated menu; with no website settings the page is the standard one.
  const website = landing.website ?? null;
  const themeStyle = website ? registrationThemeStyle(resolveRegistrationTheme(website.theme)) : undefined;
  const branding = website ? resizedRegistrationBrandingImages(resolveRegistrationBranding(website.theme), assetUrl) : undefined;
  const navigation = eventWebsiteNavigation(landing, autoCards, { pageHref });
  // The website's header photo and the event's title block are one card (#2322).
  const photoShown = Boolean(website && branding?.hero && !bannerShown);
  const anchors = website !== null;
  const anchorId = (sectionId: string) => (anchors ? eventWebsiteAnchorId(sectionId) : undefined);

  const cardCta = (href: string) => (
    pathCount > 1 ? (
      <Link className="public-event-form-cta" href={href}>
        {line(lifecycle.ctaLabel)} <ArrowRight size={17} aria-hidden="true" />
      </Link>
    ) : null
  );
  const statusBlock = (
    <section className={`public-event-status-block is-${lifecycle.state.toLowerCase()}`} aria-labelledby="event-status-title">
      <h2 id="event-status-title">{line(lifecycle.statusLabel)}</h2>
      <p>{line(lifecycle.detail)}</p>
      {lifecycle.action === "REGISTER" && showPaths && (
        <Link className="primary-button public-event-status-action" href={soleHref ?? "#registration-options"}>
          {line(lifecycle.ctaLabel)} <ArrowRight size={18} aria-hidden="true" />
        </Link>
      )}
      {lifecycle.action === "ADD_TO_CALENDAR" && (
        <AddToCalendarLink href={mainSiteHref(`/events/${encodeURIComponent(landing.event.slug)}/event.ics`, mainOrigin)} label={lifecycle.ctaLabel} />
      )}
    </section>
  );
  // On a club event the options come first, right under the director notice; the cards, resources and blocks follow (#1005).
  const optionsLayout = (
      <div className="public-event-layout is-single">
        <section className="public-event-main" aria-label={w("Registration and event information")}>
          {showPaths && (
            <div className="public-event-form-list" id="registration-options">
              <h2 className="public-event-paths-heading">{line(lifecycle.formsHeading)}</h2>
              {landing.forms.map((form, index) => (
                <article className="public-event-form-card" key={form.id}>
                  <div className="public-event-form-number" aria-hidden="true">
                    {String(index + 1).padStart(2, "0")}
                  </div>
                  <div className="public-event-form-copy" lang={english}>
                    <p className="public-registration-eyebrow">{form.audienceLabel}</p>
                    <h3>{form.title}</h3>
                    {form.differentiator && (
                      <p className="public-event-form-differentiator">{form.differentiator}</p>
                    )}
                    <p>{form.description}</p>
                    <ul aria-label={`${form.title} details`}>
                      {form.highlights.map((highlight) => <li key={highlight}>{highlight}</li>)}
                    </ul>
                  </div>
                  {cardCta(form.href)}
                </article>
              ))}
              {landing.generalLink && (
                <article className="public-event-form-card">
                  <div className="public-event-form-number" aria-hidden="true">{String(landing.forms.length + 1).padStart(2, "0")}</div>
                  <div className="public-event-form-copy">
                    <p className="public-registration-eyebrow">{w("Club directors")}</p>
                    <h3 lang={english}>{landing.generalLink.title}</h3>
                    {landing.generalLink.teams ? (
                      <p>{w("No club account yet? Register a team here without signing in.")} {keep("There is no fee.")}</p>
                    ) : (
                      <p>{w("No club account yet? Register your club here without signing in.")} {keep(landing.generalLink.noCost ? "There is no fee." : CHURCH_BILLED_NOTICE)}</p>
                    )}
                  </div>
                  {cardCta(landing.generalLink.href)}
                </article>
              )}
              {landing.groupRegistration && (
                <article className="public-event-form-card">
                  <div className="public-event-form-number" aria-hidden="true">{String(landing.forms.length + (landing.generalLink ? 2 : 1)).padStart(2, "0")}</div>
                  <div className="public-event-form-copy">
                    <p className="public-registration-eyebrow" lang={english}>{landing.groupRegistration.label}</p>
                    <h3 lang={english}>{landing.groupRegistration.title}</h3>
                    <p>{w("Not part of a club? One contact can register several people, each with their own classes.")} {keep("You'll be billed after the event; there is no payment to make now.")}</p>
                  </div>
                  {cardCta(landing.groupRegistration.href)}
                </article>
              )}
            </div>
          )}

          {marked(<EventRefundPolicy policy={landing.event.refundPolicy} />)}

          {proseSections.map((section, sectionIndex) => (
            <Fragment key={section.id}>
              {marked(<EventProseSection
                section={section}
                headingId={`public-event-information-${sectionIndex}`}
                anchorId={anchorId(section.id)}
              />)}
            </Fragment>
          ))}
        </section>
      </div>
  );

  // Help and contact: a quiet section at the end of the page (#1205). A club event's auto "Need help?" card already
  // carries the same contact, so the section drops it then (#1005).
  const helpSection = helpShown ? (
    <section className="public-event-help-section" aria-labelledby="public-event-help-title">
      <h2 id="public-event-help-title">{w("Need help?")}</h2>
      {!hideSidebarHelp && (
        <>
          <p>{w("Questions about lodging, accessibility, fees, or which form to use? Contact the event team.")}</p>
          {landing.event.supportContact && (
            <p><strong className="public-event-support-contact">{landing.event.supportContact}</strong></p>
          )}
          {contact && <a href={contact.href} lang={english}>{contact.label} <ExternalLink size={15} aria-hidden="true" /></a>}
        </>
      )}
      {landing.links.detailsUrl && (
        <a href={landing.links.detailsUrl}>{w("Schedule, speakers, and full details on {site}", { site: websiteHost(landing.links.detailsUrl) ?? w("the conference website") })} <ExternalLink size={15} aria-hidden="true" /></a>
      )}
      {photoTakedownText && <p lang={english}>Event photos: {photoTakedownText}</p>}
    </section>
  ) : null;

  // The header banner (#816) comes first and owns the page's h1. With one, the event details below it are a plain row
  // with no second title or hero (#1004); without a banner nothing changes.
  const titleBlock = (
    <>
      {heroSection && bannerShown && <EventCardTransition name={cardTransitionName}>{marked(<EventHeroBanner section={heroSection} assetUrl={assetUrl} />)}</EventCardTransition>}
      {autoCards ? (
        <EventCardTransition name={bannerShown ? null : cardTransitionName}>
        <AutoEventHeader
          words={words}
          header={autoCards.header}
          dateLabel={landing.event.dateLabel}
          timeLabel={landing.event.timeLabel}
          location={landing.event.location}
          {...whereProps}
          titleMode={!bannerShown ? "h1" : sameName(heroSection!.title, autoCards.header.title) ? "hidden" : "text"}
        />
        </EventCardTransition>
      ) : bannerShown ? (
        <section className="public-event-facts" aria-label={w("Event details")}>
          {/* The banner's title is free text; when it is not the event's name, the name still appears once, as text. */}
          {!sameName(heroSection!.title, landing.event.name) && <p className="public-event-facts-name">{landing.event.name}</p>}
          <EventWhenWhere words={words} dateLabel={landing.event.dateLabel} timeLabel={landing.event.timeLabel} location={landing.event.location} {...whereProps} />
        </section>
      ) : (
        <EventCardTransition name={cardTransitionName}>
        <section className="public-registration-hero public-event-hero">
          <div>
            <p className="public-registration-eyebrow">{words ? <>{w("Event")}: <BrandShortName /></> : <><BrandShortName /> event</>}</p>
            <h1>{landing.event.name}</h1>
            <EventWhenWhere words={words} dateLabel={landing.event.dateLabel} timeLabel={landing.event.timeLabel} location={landing.event.location} {...whereProps} />
          </div>
        </section>
        </EventCardTransition>
      )}
    </>
  );

  const page = (
    <main className={`public-registration-page public-event-page ${homeStyles.page} ${styles.eventPage}${website ? ` ${styles.website}` : ""}`}>
      {website
        ? <EventWebsiteHeader eventName={landing.event.name} logo={branding?.logo} menu={navigation.links} register={navigation.register} mainOrigin={mainOrigin} />
        : <PublicSiteBar current="events" currentKind="location" />}
      {!preview && !mainOrigin && <PublicMetricsBeacon hits={[{ metric: "EVENT_PAGE_VIEW", dimension: landing.event.slug }]} />}
      {marked(<SiteNoticesView notices={activeNotices(hubContent, calendarDateIn(new Date()))} />)}
      {marked(<TranslateHint />)}
      {banner}

      {/* One container (#720): every section below shares this width and left
          edge at every viewport, with the same side gutters on a phone. */}
      <div className="public-event-container">
      {languageSwitch}
      {words && <p className="field-help">{w("Some event details are only in English.")}</p>}
      {/* On an event website both links are in its footer (#2322). */}
      {!website && <Link className={styles.backLink} href="/events">{w("Browse all events")}</Link>}
      {!website && landing.links.detailsUrl && (
        <a className="public-event-details-link" href={landing.links.detailsUrl}>
          {w("Full event details")} <ExternalLink size={15} aria-hidden="true" />
        </a>
      )}
      {/* The look's header photo, unless the page has its own header banner block. */}
      {photoShown
        ? <div className={styles.heroCard}><div className={styles.websitePhoto}><RegistrationBannerStrip /></div>{titleBlock}</div>
        : titleBlock}

      {statusBlock}

      {onlineSchedule && (
        <section aria-labelledby="public-online-title" className={styles.online}>
          <h2 id="public-online-title">{w("Online sessions")}</h2>
          <p>{keep(`${onlineSchedule.formatLabel}.`)} {w("Registered attendees join from their registration page.")}</p>
          {onlineSchedule.sessions.length === 0 ? (
            <p>{w("Session times haven't been added yet. Check back closer to the event.")}</p>
          ) : (
            <ul lang={english}>
              {onlineSchedule.sessions.map((session) => (
                <li key={session.id}><strong>{session.title}</strong> <span>{session.whenLabel}</span></li>
              ))}
            </ul>
          )}
        </section>
      )}

      {marked(<ClubDirectorSignInNotice
        mainOrigin={mainOrigin}
        event={{
          audience: landing.event.audience,
          slug: landing.event.slug,
          registrationOpen: lifecycle.ctaEnabled,
          hasClubPortalForm: landing.forms.some((form) => form.registrationPath === "CLUB_PORTAL"),
        }}
      />)}

      {autoCards && optionsLayout}

      {landing.announcements.length > 0 && (
        <section
          className="public-event-announcement-feed"
          aria-labelledby="public-event-updates-title"
        >
          <header className="public-event-announcement-heading">
            <span aria-hidden="true"><Megaphone size={20} /></span>
            <div>
              <p className="public-registration-eyebrow">{w("Attendee feed")}</p>
              <h2 id="public-event-updates-title">{w("Event updates")}</h2>
            </div>
          </header>
          <ul className="public-event-announcement-list">
            {landing.announcements.map((announcement, index) => {
              const headingId = `public-event-announcement-${index}`;
              return (
                <li key={`${announcement.publishedAt}:${announcement.title}:${index}`}>
                  <article
                    className={[
                      "public-event-announcement",
                      `is-${announcement.priority.toLowerCase()}`,
                      announcement.isFeatured ? "is-featured" : "",
                    ].filter(Boolean).join(" ")}
                    aria-labelledby={headingId}
                  >
                    <div className="public-event-announcement-meta">
                      <span className="public-event-announcement-priority">
                        {w(announcement.priorityLabel)}
                      </span>
                      <span>{w(announcement.placementLabel)}</span>
                      <time dateTime={announcement.publishedAt}>
                        {words
                          ? w("Published {date}", { date: formatInTimeZone(announcement.publishedAt, landing.event.timezone, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }, "es-US") })
                          : <>Published {announcement.publishedLabel}</>}
                      </time>
                    </div>
                    <h3 id={headingId} lang={english}>{announcement.title}</h3>
                    <p lang={english}>{announcementBodyForDisplay(announcement.body)}</p>
                  </article>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {marked(<EventInfoCards sections={landing.contentSections} eventSlug={landing.event.slug} assetHref={assetUrl} placement="page" anchors={anchors} />)}

      {resourceSections.map((section, sectionIndex) => (
        <Fragment key={section.id}>
          {marked(<EventResourcesSection
            section={section}
            headingId={`public-event-resources-${sectionIndex}`}
            anchorId={anchorId(section.id)}
            assetUrl={assetUrl}
          />)}
        </Fragment>
      ))}

      {autoCards && marked(<AutoEventInfoCards cards={autoCards} />)}

      {/* The #816 blocks, in the order staff set them. Custom HTML is
          sanitized again here, at render, whatever was stored. */}
      {marked(<EventContentBlocks
        sections={landing.contentSections}
        placement="page"
        assetUrl={assetUrl}
        event={landing.event}
        nowMs={landing.renderedAtMs}
        sanitizedHtml={sanitizedHtmlBySection(landing.contentSections)}
        anchors={anchors}
      />)}
      {/* The frames' Content-Security-Policy applies only to a full page load. */}
      {landing.contentSections.some((section) => section.kind === "EMBED" && section.placement !== "REGISTRATION_FORM") && (
        <EventEmbedFullLoad />
      )}

      {!autoCards && optionsLayout}

      {helpSection}
      {!website && marked(<EventPageFooter hubContent={hubContent} />)}
      </div>
      {website && <EventWebsiteFooter event={landing.event} detailsUrl={landing.links.detailsUrl} links={navigation.links} register={navigation.register} contact={contact} hubContent={hubContent} mainOrigin={mainOrigin} />}
    </main>
  );
  // With no look to apply (or no website) the scope adds nothing to the page.
  return (
    <RegistrationThemeScope style={themeStyle} images={branding?.hero && website ? { hero: branding.hero } : null}>
      {page}
    </RegistrationThemeScope>
  );
}
