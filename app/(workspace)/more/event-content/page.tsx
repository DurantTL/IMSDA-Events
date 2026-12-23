import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccessRestricted } from "@/components/access-restricted";
import { EventContentWorkspace } from "@/components/event-content-workspace";
import { listEventAssets } from "@/modules/events/asset-repository";
import { sanitizedHtmlBySection } from "@/modules/events/content-html";
import { listEventContentSections } from "@/modules/events/content-repository";
import { EventWebsiteAddressPanel } from "@/components/event-website-address-panel";
import { eventSiteBaseDomain, mainSiteOrigin } from "@/modules/events/event-site-host";
import { getEventSiteAddress } from "@/modules/events/event-site-repository";
import { getEventWebsiteSettings } from "@/modules/events/website-repository";
import { findEventWebsitePage, listEventWebsitePages } from "@/modules/events/website-pages-repository";
import { eventWebsitePagePath } from "@/modules/events/website-pages";
import { getPublishedThemeRow } from "@/modules/registration-themes/repository";
import { resolveEventContext } from "@/modules/events/selection";
import { staffPageTitles } from "@/components/staff-navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { PageHeader } from "@/components/page-header";
import { EventContentStarterButton } from "@/components/event-content-starter-button";
import { publicEventPath } from "@/modules/events/share-links";
import styles from "@/components/event-content-workspace.module.css";

export const metadata: Metadata = { title: staffPageTitles.eventContent };

export default async function EventContentPage({
  searchParams,
}: {
  searchParams: Promise<{ event?: string; page?: string }>;
}) {
  const { event: requested, page: requestedPage } = await searchParams;
  const { event, permissions, user } = await resolveEventContext(requested);
  if (!permissions.includes("CONFIGURE_EVENT")) {
    return (
      <>
        <AccessRestricted
          title="The event page is restricted"
          detail="Only event administrators can change what the public event page says."
          whoToAsk="your event administrator"
        />
      </>
    );
  }
  // One extra page of the event website (#2312), edited with the same section editor.
  const extraPage = requestedPage ? await findEventWebsitePage(event.id, requestedPage) : null;
  if (requestedPage && !extraPage) notFound();
  const sections = extraPage ? await listEventContentSections(event.id, extraPage.id) : await listEventContentSections(event.id);
  const { isSaved: websiteSaved, ...website } = await getEventWebsiteSettings(event.id);
  const themeRow = await getPublishedThemeRow(event.id);
  // The event website's own address (#2330), only while the server has a base domain set.
  const baseDomain = extraPage ? null : eventSiteBaseDomain();
  const siteAddress = baseDomain ? await getEventSiteAddress(event.id) : { address: "", useForLinks: false };
  const workspace = (
    <EventContentWorkspace
      key={extraPage ? `${event.id}:${extraPage.id}` : event.id}
      eventId={event.id}
      eventName={event.name}
      eventSlug={event.slug}
      eventTiming={{
        startsAt: event.startsAt.toISOString(),
        endsAt: event.endsAt.toISOString(),
        timezone: event.timezone,
      }}
      isSystemAdmin={user.globalRole === "SYSTEM_ADMIN"}
      initialSections={sections}
      initialSanitizedHtml={sanitizedHtmlBySection(sections)}
      initialAssets={await listEventAssets(event.id)}
      initialWebsite={website}
      websiteSaved={websiteSaved}
      hasPublishedLook={themeRow !== null}
      initialPages={extraPage ? [] : await listEventWebsitePages(event.id)}
      page={extraPage ?? undefined}
      websiteAddressPanel={baseDomain ? (
        <EventWebsiteAddressPanel
          eventId={event.id}
          initial={siteAddress}
          baseDomain={baseDomain}
          mainOrigin={mainSiteOrigin()}
          canEdit={user.globalRole === "SYSTEM_ADMIN"}
          websiteOn={website.isEnabled}
        />
      ) : null}
    />
  );
  if (extraPage) {
    return (
      <>
        <AdminPageHeader path="/more/event-content" eventId={event.id} />
        <PageHeader
          title={extraPage.title}
          exactName
          back={{ href: `/more/event-content?event=${encodeURIComponent(event.id)}#event-content-pages`, label: staffPageTitles.eventContent }}
          description={`An extra page of the event website, ${extraPage.isPublished ? "published" : "not published yet"}.`}
          actions={extraPage.isPublished && website.isEnabled ? (
            <li>
              <a href={eventWebsitePagePath(event.slug, extraPage.slug)} target="_blank" rel="noreferrer">View public page</a>
            </li>
          ) : undefined}
        />
        {workspace}
      </>
    );
  }
  return (
    <>
      <AdminPageHeader path="/more/event-content" eventId={event.id} />
      <PageHeader
        title={staffPageTitles.eventContent}
        description="What the public event page says: speaker bios, schedules, lodging and downloads."
        secondary={<EventContentStarterButton />}
        actions={
          <li>
            <a href={publicEventPath({ slug: event.slug })} target="_blank" rel="noreferrer">View public page</a>
          </li>
        }
        below={
          <nav aria-label="On this page">
            <ul className={styles.anchors}>
              <li><a href="#event-content-uploads">Uploads</a></li>
              <li><a href="#event-content-sections">Sections</a></li>
              <li><a href="#event-content-website">Event website</a></li>
              {baseDomain && <li><a href="#event-content-website-address">Website address</a></li>}
              <li><a href="#event-content-pages">Website pages</a></li>
              <li><a href="#event-content-preview-link">Preview link</a></li>
              <li><a href="#event-content-versions">Published versions</a></li>
            </ul>
          </nav>
        }
      />
      {workspace}
    </>
  );
}
