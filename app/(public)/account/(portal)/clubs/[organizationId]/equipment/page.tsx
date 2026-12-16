import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubEquipment } from "@/components/club-equipment";
import { loadClubEquipment } from "@/modules/club-equipment/repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Equipment and loans" };
export const dynamic = "force-dynamic";

/**
 * The optional equipment page (#1699): what the club owns, what is out on loan and what is overdue. Only the club's director
 * and deputy (and staff acting as the director), and only while the club has switched equipment on in Club settings; anyone
 * else, and a club that has not, gets "not found". No photos are stored.
 */
export default async function ClubEquipmentPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const list = await loadClubEquipment(organizationId, access.capabilities);
  if (!list) notFound();
  const base = `/account/clubs/${organizationId}`;
  return (
    <>
      <BackLink href={`${base}/tools`}>Back to Club tools</BackLink>
      <section aria-labelledby="equipment-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <h2 id="equipment-heading">Equipment and loans</h2>
        </div>
        <p className="quiet-copy">
          Keep a list of what your club owns, lend an item to a member or staff person with a due date, and take it back with the
          condition it came back in. An item that comes back in worse condition than it was listed in is marked down to match.
          Only your club&apos;s director and deputy can use this page. You can turn it off in{" "}
          <a href={`${base}/club-info#club-optional-features`}>Club settings</a>; your list is kept.
        </p>
        <ClubEquipment list={list} organizationId={organizationId} />
      </section>
    </>
  );
}
