import { parseTimelineFilters } from "@/modules/communications/timeline-domain";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { mayHandOutItem, parseGrantParam, parsePeopleQuery, planGrantItems } from "@/modules/system-admin/people-directory-model";
import { PendingInvites } from "@/components/pending-invites";
import { PersonAccess, PersonIdentity } from "@/components/person-access";
import { DetailPage } from "@/components/page-templates/detail-page";
import { AdminProfilePhoto } from "@/components/admin-profile-photo";
import { getMemberPhotoState } from "@/modules/profile-photos/member-photos";
import { getProfilePhotoState } from "@/modules/profile-photos/repository";
import { PersonGrantPanel } from "@/components/person-grant-panel";
import { listPendingInvites } from "@/modules/system-admin/pending-invites";
import { AdminPageHeader } from "@/components/admin-page-header";
import styles from "@/components/people-directory.module.css";
import { resolvePeopleViewer } from "@/modules/system-admin/people-access";
import { PersonCommunicationsSection } from "@/components/person-communications";
import { loadPersonCommunications } from "@/modules/system-admin/person-communications";
import { getPersonDetail, listClubOptions, listEventOptions } from "@/modules/system-admin/people-directory";
import { isUnionOnlyClubsAdministrator } from "@/modules/access/club-event-access";

export const metadata: Metadata = { title: "Staff and access" };
export const dynamic = "force-dynamic";

export default async function PersonAccessPage({
  params,
  searchParams,
}: {
  params: Promise<{ kind: string; id: string }>;
  searchParams: Promise<{ from?: string | string[]; grant?: string | string[]; communications?: string | string[]; type?: string | string[]; delivery?: string | string[]; since?: string | string[]; until?: string | string[] }>;
}) {
  const viewer = await resolvePeopleViewer();
  if (!viewer.user) redirect(await staffLoginRedirectPath());
  if (!viewer.scope) redirect("/no-access");
  const { kind, id } = await params;
  // The search this person was opened from, so Back returns to it (same parsing as the list).
  const query = await searchParams;
  const from = parsePeopleQuery(query.from);
  const grantItems = parseGrantParam(query.grant);
  if ((kind !== "staff" && kind !== "account") || id.length > 64) notFound();
  const person = await getPersonDetail(kind, id, viewer.scope);
  if (!person) notFound();
  const full = viewer.scope === "full";
  const [eventOptions, clubOptions, pending] = await Promise.all([
    full ? listEventOptions() : [],
    listClubOptions(),
    // Invites addressed to this person's staff or website email (a Clubs Administrator never sees staff logins).
    listPendingInvites({ emails: [person.staffEmail, person.accountEmail].filter((email): email is string => Boolean(email)), scope: viewer.scope }),
  ]);
  const limitedRoles = await isUnionOnlyClubsAdministrator(viewer.user.id);
  const offeredItems = limitedRoles ? grantItems.filter(mayHandOutItem) : grantItems;
  const grantRows = planGrantItems(offeredItems, viewer.scope, {
    hasStaff: person.staffId !== null,
    hasAccount: person.accountId !== null,
    systemAdministrator: person.systemAdministrator,
    clubsAdministrator: person.clubsAdministrator,
    youthAdministrator: person.youthAdministrator,
    unionAdministrator: person.unionAdministrator === true,
    areaCoordinator: person.areaCoordinator,
    activeEvents: (person.events ?? []).filter((event) => event.active).map((event) => ({ eventId: event.eventId, role: event.role })),
    clubRoles: person.clubs.filter((club) => club.status === "active" || club.status === "scheduled").map((club) => ({ organizationId: club.organizationId, role: club.role })),
  });
  // A system administrator can remove an inappropriate staff photo (#1640); nobody else sees it here.
  const photo = full && person.staffId ? await getProfilePhotoState(person.staffId) : null;
  // The linked registration account's own photo, which it may show to other members: removed here too.
  const accountPhoto = full && person.accountId ? await getMemberPhotoState({ kind: "account", id: person.accountId }) : null;
  // Cross-event history (#179): a system administrator only, loaded (and audited) only when asked for with ?communications=1.
  const filters = parseTimelineFilters((name) => (typeof query[name] === "string" ? query[name] : ""));
  const communications = full && query.communications === "1"
    ? await loadPersonCommunications({ userId: viewer.user.id, scope: viewer.scope, globalRole: viewer.user.globalRole === "SYSTEM_ADMIN" ? "SYSTEM_ADMIN" : null }, { kind, id, staffId: person.staffId, accountId: person.accountId }, { filters })
    : null;
  const cleanHref = `/admin/people/${kind}/${encodeURIComponent(id)}${from ? `?from=${encodeURIComponent(from)}` : ""}`;
  return (
    <>
      {/* The back link is the header's: one link, named for where it goes. */}
      <AdminPageHeader back={null} path={`/admin/people/${kind}/${id}`} />
      <DetailPage
        header={{
          title: person.name || person.email,
          exactName: true,
          back: { href: from ? `/admin/people?q=${encodeURIComponent(from)}` : "/admin/people", label: "Back to Staff and access" },
          below: <PersonIdentity person={person} />,
        }}
      >
        {photo?.hasPhoto && photo.version !== null && person.staffId ? (
          <div className={styles.wrap}>
            <AdminProfilePhoto displayName={person.staff?.displayName ?? person.name} userId={person.staffId} version={photo.version} />
          </div>
        ) : null}
        {accountPhoto?.hasPhoto && accountPhoto.version !== null && person.accountId ? (
          <div className={styles.wrap}>
            <AdminProfilePhoto account displayName={person.name || person.email} userId={person.accountId} version={accountPhoto.version} />
          </div>
        ) : null}
        {grantRows.length > 0 || pending.invites.length > 0 ? (
          <div className={styles.wrap}>
            {grantRows.length > 0 ? (
              <PersonGrantPanel
                cleanHref={cleanHref}
                clubNames={Object.fromEntries(clubOptions.map((club) => [club.id, club.name]))}
                eventNames={Object.fromEntries(eventOptions.map((event) => [event.id, event.name]))}
                person={{ staffId: person.staffId, accountId: person.accountId, staffEmail: person.staffEmail, accountEmail: person.accountEmail, displayName: person.staff?.displayName ?? person.name }}
                rows={grantRows}
              />
            ) : null}
            <PendingInvites emailConfigured={pending.emailConfigured} heading="Pending invites for this person" invites={pending.invites} />
          </div>
        ) : null}
        <PersonAccess
          limitedRoles={limitedRoles}
          clubOptions={clubOptions}
          eventOptions={eventOptions}
          linkedEmailChangesTogether={full}
          person={person}
          scope={viewer.scope}
          viewerUserId={viewer.user.id}
        />
        {full ? (
          <div className={styles.wrap}>
            <PersonCommunicationsSection
              closeHref={cleanHref}
              communications={communications}
              exportPath={`/api/admin/people/${kind}/${encodeURIComponent(id)}/communications/export`}
              filters={filters}
              from={from}
              path={`/admin/people/${kind}/${encodeURIComponent(id)}`}
              openHref={`${cleanHref}${cleanHref.includes("?") ? "&" : "?"}communications=1#person-communications-heading`}
            />
          </div>
        ) : null}
      </DetailPage>
    </>
  );
}
