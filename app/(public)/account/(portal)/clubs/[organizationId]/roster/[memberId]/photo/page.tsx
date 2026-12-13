import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { MemberPhotoCard } from "@/components/member-photo-card";
import { PortalSectionHeading } from "@/components/portal-section-heading";
import { ExactValue } from "@/components/exact-value";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { assertRosterMemberPhotoAllowed, getMemberPhotoState, MemberPhotoError } from "@/modules/profile-photos/member-photos";
import {
  CLUB_MEMBER_PHOTO_CONSENT_TEXT,
  CLUB_MEMBER_PHOTO_CONSENT_VERSION,
  consentTextIsPlaceholder,
} from "@/modules/profile-photos/member-photo-domain";

export const metadata: Metadata = { title: "Profile photo", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * A club director or deputy adds a photo for an adult member or staff member who has no account (#1640). The page does not
 * exist while the conference switch is off, for a youth or underage row, or for a person who has an account (they add their
 * own photo). The consent wording comes from one constant; it is a placeholder until the conference approves it.
 */
export default async function ClubMemberPhotoPage({ params }: { params: Promise<{ organizationId: string; memberId: string }> }) {
  const { organizationId, memberId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (!access.capabilities.manageTeam) notFound();
  let member: Awaited<ReturnType<typeof assertRosterMemberPhotoAllowed>>;
  try {
    member = await assertRosterMemberPhotoAllowed(organizationId, memberId);
  } catch (error) {
    if (error instanceof MemberPhotoError) notFound();
    throw error;
  }
  const [person, state] = await Promise.all([
    getPrisma().clubRosterMember.findUnique({
      where: { id: member.id },
      select: { person: { select: { firstName: true, lastName: true } } },
    }),
    getMemberPhotoState({ kind: "roster", id: member.id }),
  ]);
  const name = formatPersonName({ firstName: person?.person?.firstName, lastName: person?.person?.lastName }) || "this member";
  const rosterHref = `/account/clubs/${encodeURIComponent(organizationId)}/roster`;
  return (
    <section className="page-stack club-form-page">
      <BackLink href={rosterHref}>Back to roster</BackLink>
      <PortalSectionHeading eyebrow="Club roster" title={<>Profile photo: <ExactValue>{name}</ExactValue></>}>
        <p className="quiet-copy">Adults only. Once this person has an account they can remove the photo themselves.</p>
      </PortalSectionHeading>
      <MemberPhotoCard
        addedByName={state.addedByName}
        consent={{ version: CLUB_MEMBER_PHOTO_CONSENT_VERSION, text: CLUB_MEMBER_PHOTO_CONSENT_TEXT, placeholder: consentTextIsPlaceholder() }}
        endpoint={`/api/attendee/clubs/${encodeURIComponent(organizationId)}/roster/${encodeURIComponent(member.id)}/photo`}
        mode="director"
        name={name}
        removedByStaffAt={state.removedByStaffAt?.toISOString() ?? null}
        subject={{ kind: "roster", id: member.id }}
        version={state.version}
      />
    </section>
  );
}
