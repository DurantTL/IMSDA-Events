/**
 * On an event website's own address (#2330) a link to a page of this site must name the main site. `mainOrigin` is
 * undefined on the main site, where every link stays as it is. Relative links in staff-written text are not rewritten
 * here: `proxy.ts` sends them to the main site when followed.
 */
export function mainSiteHref(href: string, mainOrigin: string | undefined) {
  return mainOrigin && href.startsWith("/") && !href.startsWith("//") ? `${mainOrigin}${href}` : href;
}

/** The registration paths of an event, pointed at the main site. */
export function landingWithMainSiteLinks<
  Landing extends {
    forms: ReadonlyArray<{ href: string }>;
    generalLink?: { href: string } | null;
    groupRegistration?: { href: string } | null;
  },
>(landing: Landing, mainOrigin: string): Landing {
  const move = <Entry extends { href: string }>(entry: Entry): Entry => ({ ...entry, href: mainSiteHref(entry.href, mainOrigin) });
  return {
    ...landing,
    forms: landing.forms.map(move),
    generalLink: landing.generalLink ? move(landing.generalLink) : landing.generalLink,
    groupRegistration: landing.groupRegistration ? move(landing.groupRegistration) : landing.groupRegistration,
  };
}

/** The site's notices and footer links, pointed at the main site. */
export function hubContentWithMainSiteLinks<
  Content extends {
    notices: ReadonlyArray<{ linkHref?: string }>;
    footer: { links: ReadonlyArray<{ href: string }> };
  },
>(content: Content, mainOrigin: string): Content {
  return {
    ...content,
    notices: content.notices.map((notice) => (notice.linkHref ? { ...notice, linkHref: mainSiteHref(notice.linkHref, mainOrigin) } : notice)),
    footer: { ...content.footer, links: content.footer.links.map((link) => ({ ...link, href: mainSiteHref(link.href, mainOrigin) })) },
  };
}
