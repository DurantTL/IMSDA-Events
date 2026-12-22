import { BookOpenText, ExternalLink, FileDown, Paperclip } from "lucide-react";
import { HubLink } from "@/components/site-notices-view";
import homeStyles from "@/components/public-home-page.module.css";
import { splitVerse } from "@/modules/site-content/hub-content-domain";
import type { getPublishedHubContent } from "@/modules/site-content/hub-content";
import type { getAutoEventInfoCards } from "@/modules/event-info-cards/repository";
import type { EventContentSectionRecord } from "@/modules/events/content-repository";
import { contentBlocks } from "@/modules/events/content-schemas";
import type { PublicEventLanding } from "@/modules/events/public-repository";
import { resolveEventWebsiteMenu, type EventWebsiteLink } from "@/modules/events/website";

/** Parts the event page and the event website's extra pages (#2312) draw the same way. */

type AutoCards = Awaited<ReturnType<typeof getAutoEventInfoCards>>;
type HubContent = Awaited<ReturnType<typeof getPublishedHubContent>>;

/** Which parts the event page has, for the page itself and for menu links that lead into it. */
export function eventPageShape(landing: PublicEventLanding, autoCards: AutoCards) {
  // A club event's auto "Need help?" card has only an email. The sidebar card stays unless it would add nothing: no support
  // contact of its own (or the same one as the auto card) (#1005).
  const supportContact = landing.event.supportContact?.trim() ?? "";
  const hideSidebarHelp = Boolean(autoCards?.help)
    && (supportContact === "" || supportContact.toLowerCase() === autoCards!.help!.email.trim().toLowerCase());
  // Registration paths (forms, the club general link, the group form) are listed only when one of them can be used now;
  // before opening, when full or closed the status block says so, once (#1205).
  const pathCount = landing.forms.length + (landing.generalLink ? 1 : 0) + (landing.groupRegistration ? 1 : 0);
  return {
    hideSidebarHelp,
    pathCount,
    showPaths: landing.lifecycle.action === "REGISTER" && pathCount > 0,
    helpShown: !hideSidebarHelp || Boolean(landing.links.detailsUrl),
  };
}

/** The event website's header menu. `base` and `currentPageId` are set on an extra page. */
export function eventWebsiteMenuLinks(
  landing: PublicEventLanding,
  autoCards: AutoCards,
  options: { pageHref: (pageSlug: string) => string; base?: string; currentPageId?: string },
): EventWebsiteLink[] {
  if (!landing.website) return [];
  const { showPaths, helpShown } = eventPageShape(landing, autoCards);
  return resolveEventWebsiteMenu(landing.website.menu, landing.contentSections, {
    registerHref: showPaths ? "#registration-options" : "#event-status-title",
    // A club event's own "Need help?" card carries the contact, so it wins.
    helpHref: autoCards?.help ? "#auto-info-help-title" : helpShown ? "#public-event-help-title" : null,
  }, {
    list: landing.website.pages,
    hrefFor: options.pageHref,
    base: options.base,
    currentPageId: options.currentPageId,
  });
}

/**
 * What the event website's header and footer link to (#2322): the menu (with Home when there are extra pages) and the
 * Register button when registration can be used. With the button, Register leaves the plain links.
 */
export function eventWebsiteNavigation(
  landing: PublicEventLanding,
  autoCards: AutoCards,
  options: { pageHref: (pageSlug: string) => string; base?: string; currentPageId?: string },
): { links: EventWebsiteLink[]; register: { label: string; href: string } | null } {
  if (!landing.website) return { links: [], register: null };
  const { showPaths, pathCount } = eventPageShape(landing, autoCards);
  const base = options.base ?? "";
  const registerAnchor = `${base}#registration-options`;
  // The header already has a Help button, so the contact item staff left as "Help" reads "Contact" (unless they use it).
  const contactTaken = landing.website.menu.some((item) => item.label.trim().toLowerCase() === "contact");
  const menu = landing.website.menu.map((item) => (
    item.type === "HELP" && !contactTaken && item.label.trim().toLowerCase() === "help" ? { ...item, label: "Contact" } : item
  ));
  const resolved = eventWebsiteMenuLinks({ ...landing, website: { ...landing.website, menu } }, autoCards, options);
  const registerItem = landing.website.menu.find((item) => item.type === "REGISTER");
  // One way to register goes straight to it, as the status block's button does.
  const soleHref = pathCount === 1 ? (landing.forms[0]?.href ?? landing.generalLink?.href ?? landing.groupRegistration?.href) : undefined;
  const register = showPaths ? { label: registerItem?.label ?? "Register", href: soleHref ?? registerAnchor } : null;
  const links = resolved.filter((link) => !(register && !link.external && link.href === registerAnchor));
  if ((landing.website.pages?.length ?? 0) > 0) {
    const onEventPage = options.base === undefined;
    links.unshift({ label: "Home", href: options.base ?? "#main-content", external: false, ...(onEventPage ? { current: "page" as const } : {}) });
  }
  return { links, register };
}

export function EventProseSection({ section, headingId, anchorId }: {
  section: EventContentSectionRecord;
  headingId: string;
  anchorId?: string;
}) {
  return (
    <section className="public-event-prose" aria-labelledby={headingId} id={anchorId}>
      <header className="public-event-content-heading">
        <span aria-hidden="true"><BookOpenText size={20} /></span>
        <div>
          <p className="public-registration-eyebrow">Event information</p>
          <h2 id={headingId}>{section.title}</h2>
        </div>
      </header>
      {/* Blocks contain plain text, never markup. React escapes every
          item, so authored event content cannot become an injection. */}
      <div className="public-event-prose-body">
        {contentBlocks(section.body).map((block, blockIndex) => {
          if (block.kind === "UNORDERED_LIST") {
            return (
              <ul key={blockIndex}>
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>{item}</li>
                ))}
              </ul>
            );
          }
          if (block.kind === "ORDERED_LIST") {
            return (
              <ol key={blockIndex}>
                {block.items.map((item, itemIndex) => (
                  <li value={item.value} key={itemIndex}>{item.text}</li>
                ))}
              </ol>
            );
          }
          return <p key={blockIndex}>{block.text}</p>;
        })}
      </div>
    </section>
  );
}

export function EventResourcesSection({ section, headingId, anchorId, assetUrl }: {
  section: EventContentSectionRecord;
  headingId: string;
  anchorId?: string;
  assetUrl: (assetId: string) => string;
}) {
  return (
    <section className="public-event-resources" aria-labelledby={headingId} id={anchorId}>
      <header className="public-event-content-heading">
        <span aria-hidden="true"><Paperclip size={20} /></span>
        <div>
          <p className="public-registration-eyebrow">Event resources</p>
          <h2 id={headingId}>{section.title}</h2>
        </div>
      </header>
      <ul>
        {section.links.map((link, linkIndex) => (
          <li key={`${section.id}:${linkIndex}`}>
            {/* An uploaded file is served from here; anything else is
                off-site, so it gets the usual untrusted-target guards. */}
            <a
              href={link.assetId
                ? assetUrl(link.assetId)
                : link.url ?? "#"}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span className="public-event-resource-icon" aria-hidden="true">
                {link.assetId ? <FileDown size={19} /> : <ExternalLink size={18} />}
              </span>
              <span>
                <strong>{link.label}</strong>
                {link.description && <small>{link.description}</small>}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function EventPageFooter({ hubContent }: { hubContent: HubContent }) {
  const verse = hubContent.footer.verse ? splitVerse(hubContent.footer.verse) : null;
  return (
    <footer className="home-footer">
      {verse && <p className="home-footer-verse">{verse.text}{verse.cite && <> <cite>{verse.cite}</cite></>}</p>}
      {hubContent.footer.contactLines.map((line, index) => <p className={homeStyles.homeFooterContact} key={`${index}-${line}`}>{line}</p>)}
      {hubContent.footer.links.length > 0 && <nav aria-label="Footer links" className={homeStyles.homeFooterLinks}><ul>
        {hubContent.footer.links.map((link, index) => <li key={`${link.href}-${index}`}><HubLink href={link.href}>{link.label}</HubLink></li>)}
      </ul></nav>}
    </footer>
  );
}
