import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubTools } from "@/components/club-tools";
import { loadClubTools } from "@/modules/club-features/tools-repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Club tools" };
export const dynamic = "force-dynamic";

/**
 * Club tools (#2104): one page for the optional features a club has turned on (#1709), so a feature needs no tab of its
 * own. It lists only the features this role can already open, with a short status line where that is cheap and allowed;
 * the director and deputy also see the features still off. It is a list of links and grants no access: every feature page
 * checks the role and the switch itself. A role that can open none of the turned-on features gets "not found".
 */
export default async function ClubToolsPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const view = await loadClubTools(organizationId, access.capabilities);
  if (view.on.length === 0) notFound();
  const base = `/account/clubs/${organizationId}`;
  return (
    <section aria-labelledby="club-tools-heading" className="public-manage-card">
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow">{access.club.name}</p>
        <h2 id="club-tools-heading">Club tools</h2>
      </div>
      <p className="quiet-copy">
        The optional features your club has turned on. Each opens its own page. Your club director or deputy turns features on and off in Club settings.
      </p>
      <ClubTools base={base} view={view} />
    </section>
  );
}
