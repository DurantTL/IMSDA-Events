import type { Metadata } from "next";

/** The title, description and sharing tags of a public event page and its extra pages, on either address (#2330). */

type Named = { name: string; dateLabel: string };

export function eventPageMetadata(event: Named, url: string, siteName: string): Metadata {
  const title = `${event.name} registration`;
  const description = `View details and choose a registration form for ${event.name}, ${event.dateLabel}.`;
  return {
    title,
    description,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: { title, description, type: "website", siteName, url },
  };
}

export function eventExtraPageMetadata(event: Named, pageTitle: string, url: string, siteName: string): Metadata {
  const title = `${pageTitle}: ${event.name}`;
  return {
    title,
    description: `${pageTitle} for ${event.name}, ${event.dateLabel}.`,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: { title, type: "website", siteName, url },
  };
}
