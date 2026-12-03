/**
 * Links to the certificate print pages (#2052), pure. The print page only shows a preview; recording is a separate
 * button that posts to a route, and that route sends the person back here. The layout and logo choices travel in the
 * query so the page looks the same after recording.
 */
import { clubAwardPrintQuery, type ClubAwardInput } from "@/modules/club-certificates/club-award-domain";
import type { CertificateLayout } from "@/modules/club-certificates/layout";
import type { CertificateLogo } from "@/modules/club-certificates/logo";

export const CLUB_AWARDS_PRINT_PATH = "/admin/clubs/awards/print";

export function clubCertificatesPrintPath(organizationId: string): string {
  return `/account/clubs/${encodeURIComponent(organizationId)}/certificates/print`;
}

type Choices = { layout: CertificateLayout; logo: CertificateLogo | null };

function withChoices(query: URLSearchParams, { layout, logo }: Choices, after?: "printed" | "problem") {
  if (layout !== "1") query.set("layout", layout);
  if (logo) query.set("logo", logo);
  if (after === "printed") query.set("printed", "1");
  if (after === "problem") query.set("problem", "1");
  return query;
}

/** The club's print page for the picked completions; `after` marks a return from "Record and print" (print once) or from a failed record. */
export function clubCertificatesPrintHref(organizationId: string, items: readonly string[], choices: Choices, after?: "printed" | "problem"): string {
  const query = new URLSearchParams();
  for (const item of items) query.append("items", item);
  const text = withChoices(query, choices, after).toString();
  return `${clubCertificatesPrintPath(organizationId)}${text ? `?${text}` : ""}`;
}

/** The conference award print page for the picked clubs. */
export function clubAwardsPrintHref(input: ClubAwardInput, choices: Choices, after?: "printed" | "problem"): string {
  return `${CLUB_AWARDS_PRINT_PATH}?${withChoices(clubAwardPrintQuery(input), choices, after).toString()}`;
}
