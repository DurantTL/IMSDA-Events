import type { ReactNode } from "react";
import { systemRoleText } from "@/modules/access/role-descriptions";
import type { PersonDetail } from "@/modules/system-admin/people-directory";
import { clubDirectorRoleLabels, type ClubRole } from "@/modules/organizations/director-grants-domain";
import {
  AccountActions,
  AddClubRole,
  AddToEvent,
  EventMembershipControls,
  RevokeClubRole,
  AreaCoordinatorMinistries,
  RoleToggle,
} from "@/components/person-access-controls";
import styles from "./people-directory.module.css";

type Tone = "green" | "gold" | "coral";

function Chip({ tone, children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`${styles.chip} ${tone ? styles[tone] : styles.kind}`}>{children}</span>;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <li className={styles.fact}>
      <strong>{label}</strong>
      <span className={styles.factValue}>{children}</span>
    </li>
  );
}

function when(value: string | null) {
  return value ? new Date(value).toLocaleDateString("en-US", { timeZone: "UTC" }) : "Never";
}

function OnOff({ on, offLabel = "Off" }: { on: boolean; offLabel?: string }) {
  return on ? <Chip tone="green">On</Chip> : <Chip>{offLabel}</Chip>;
}

/** The email and the kinds of account under the person's name (the header's `below` slot). */
export function PersonIdentity({ person }: { person: Pick<PersonDetail, "email" | "staffId" | "accountId"> }) {
  return (
    <div className={styles.who}>
      <span translate="no">{person.email}</span>
      <ul aria-label="Account kinds" className={styles.chips}>
        {person.staffId !== null ? <li className={`${styles.chip} ${styles.kind}`}>Staff login</li> : null}
        {person.accountId !== null ? <li className={`${styles.chip} ${styles.kind}`}>Website account</li> : null}
      </ul>
    </div>
  );
}

/**
 * The person page (#1275): System-wide, Events, Clubs and Account. A control is drawn only when the route behind it
 * would admit the viewer: system administrators get all of them; a Clubs Administrator gets the Area Coordinator and
 * club role controls and a read-only view of the rest, with Events and Account left out. The server still decides.
 */
export function PersonAccess({
  person,
  scope,
  viewerUserId,
  eventOptions,
  clubOptions,
  linkedEmailChangesTogether,
  limitedRoles = false,
}: {
  person: PersonDetail;
  scope: "full" | "clubs";
  viewerUserId: string;
  eventOptions: ReadonlyArray<{ id: string; name: string }>;
  clubOptions: ReadonlyArray<{ id: string; name: string }>;
  linkedEmailChangesTogether: boolean;
  limitedRoles?: boolean;
}) {
  const hasStaff = person.staffId !== null;
  const hasAccount = person.accountId !== null;
  const full = scope === "full";
  const isSelf = person.staffId !== null && person.staffId === viewerUserId;
  const name = person.name || person.email;
  const onEventIds = new Set((person.events ?? []).map((event) => event.eventId));
  const addableEvents = eventOptions.filter((event) => !onEventIds.has(event.id));
  return (
    <div className={styles.wrap}>
      <section aria-labelledby="people-system-wide" className={styles.box}>
        <h2 id="people-system-wide">System-wide</h2>
        <p className={styles.lead}>System-wide roles apply everywhere, not to one event or club.</p>
        <ul className={styles.facts}>
          <Fact label={systemRoleText.SYSTEM_ADMIN.name}>
            {!hasStaff ? <span className={styles.muted}>Needs a staff login</span>
              : full && !isSelf ? <RoleToggle kind="system-administrator" name={name} on={person.systemAdministrator} userId={person.staffId!} />
                : full && !person.systemAdministrator ? <RoleToggle kind="system-administrator" name={name} on={false} userId={person.staffId!} />
                  : <>
                    <OnOff on={person.systemAdministrator} />
                    {full ? <span className={styles.note}>You can&apos;t remove your own.</span> : null}
                  </>}
          </Fact>
          <Fact label={systemRoleText.CLUBS_ADMIN.name}>
            {!hasStaff ? <span className={styles.muted}>Needs a staff login</span>
              : full && !person.systemAdministrator ? <RoleToggle kind="clubs-administrator" name={name} on={person.clubsAdministrator} userId={person.staffId!} />
                : <>
                  <OnOff on={person.clubsAdministrator} />
                  {person.systemAdministrator ? <span className={styles.note}>A system administrator already has every club area.</span> : null}
                </>}
          </Fact>
          {full ? (
            <Fact label={systemRoleText.YOUTH_ADMIN.name}>
              {!hasStaff ? <span className={styles.muted}>Needs a staff login</span>
                : !person.systemAdministrator ? (
                  <>
                    <RoleToggle kind="youth-administrator" name={name} on={person.youthAdministrator} userId={person.staffId!} />
                    <span className={styles.note}>The conference youth director: the Area Coordinator view plus the Youth directory.</span>
                  </>
                ) : (
                  <>
                    <OnOff on={person.youthAdministrator} />
                    <span className={styles.note}>A system administrator can already open the Youth directory.</span>
                  </>
                )}
            </Fact>
          ) : null}
          {full && person.unionAdministrator !== null && person.unionAdministrator !== undefined ? (
            <Fact label={systemRoleText.UNION_ADMIN.name}>
              {!hasStaff ? <span className={styles.muted}>Needs a staff login</span>
                : !person.systemAdministrator ? (
                  <>
                    <RoleToggle kind="union-administrator" name={name} on={person.unionAdministrator} userId={person.staffId!} />
                    <span className={styles.note}>{person.unionAdministratorDormant ? "This copy is not set as a union's, so this role does nothing now." : "Creates events, runs every event and looks after every club."}</span>
                  </>
                ) : (
                  <>
                    <OnOff on={person.unionAdministrator} />
                    <span className={styles.note}>A system administrator can already do all of this.</span>
                  </>
                )}
            </Fact>
          ) : null}
          <Fact label={systemRoleText.SITE_CONTENT_EDITOR.name}>
            {!hasStaff ? <span className={styles.muted}>Needs a staff login</span>
              : full && !person.systemAdministrator ? (
                <>
                  <RoleToggle kind="site-content-editor" name={name} on={person.siteContentEditor} userId={person.staffId!} />
                  <span className={styles.note}>Edits the public homepage, notices and navigation.</span>
                </>
              ) : (
                <>
                  <OnOff on={person.siteContentEditor} />
                  {person.systemAdministrator ? <span className={styles.note}>A system administrator can already edit the site content.</span> : null}
                </>
              )}
          </Fact>
          <Fact label={systemRoleText.AREA_COORDINATOR.name}>
            {hasAccount
              ? limitedRoles && !person.areaCoordinator ? <OnOff on={false} /> : (
                <>
                  <RoleToggle accountId={person.accountId!} kind="area-coordinator" name={name} on={person.areaCoordinator} />
                  {person.areaCoordinator && !limitedRoles ? (
                    <AreaCoordinatorMinistries accountId={person.accountId!} ministries={person.areaCoordinatorMinistries ?? ["PATHFINDER"]} name={name} />
                  ) : null}
                </>
              )
              : <span className={styles.muted}>Needs a website account</span>}
          </Fact>
          {full ? (
            <Fact label="TLT director setting">
              {hasAccount && person.areaCoordinator
                ? (
                  <>
                    <RoleToggle accountId={person.accountId!} kind="tlt-director" name={name} on={person.tltDirector === true} />
                    <span className={styles.note}>Lets this Area Coordinator see and keep the list of every TLT. Needs their second sign-in step.</span>
                  </>
                )
                : <span className={styles.muted}>Needs the Area Coordinator role first</span>}
            </Fact>
          ) : null}
        </ul>
      </section>

      {scope === "full" && person.events ? (
        <section aria-labelledby="people-events" className={styles.box}>
          <h2 id="people-events">Events</h2>
          <p className={styles.lead}>Event staff membership: one role on each event team. Health information and Finalize invoices are explicit extras, given separately from the role.</p>
          {!hasStaff ? (
            <p className={styles.lead}>Needs a staff login.</p>
          ) : person.events.length === 0 ? (
            <p className={styles.lead}>Not on any event team.</p>
          ) : (
            <ul className={styles.facts}>
              {person.events.map((event) => (
                <EventMembershipControls key={event.membershipId} membership={event} name={name} targetIsSystemAdministrator={person.systemAdministrator} />
              ))}
            </ul>
          )}
          {hasStaff ? <AddToEvent displayName={person.staff?.displayName ?? name} email={person.staffEmail ?? person.email} events={addableEvents} /> : null}
        </section>
      ) : null}

      <section aria-labelledby="people-clubs" className={styles.box}>
        <h2 id="people-clubs">Clubs</h2>
        <p className={styles.lead}>Club roles: what this person can do for one club, from the website account.</p>
        {!hasAccount ? (
          <p className={styles.lead}>Needs a website account.</p>
        ) : person.clubs.length === 0 ? (
          <p className={styles.lead}>No club roles.</p>
        ) : (
          <ul className={styles.facts}>
            {person.clubs.map((club) => (
              <Fact key={club.grantId} label={club.clubName}>
                <Chip>{clubDirectorRoleLabels[club.role as ClubRole] ?? club.role}</Chip>
                <Chip tone={club.status === "active" ? "green" : club.status === "scheduled" ? undefined : "coral"}>
                  {club.status === "active" ? "Active"
                    : club.status === "scheduled" ? `Scheduled (starts ${new Date(club.effectiveFrom).toLocaleDateString("en-US", { timeZone: "UTC" })})`
                      : club.status === "ended" ? "Ended" : "Revoked"}
                </Chip>
                {club.status === "active" || club.status === "scheduled" ? (
                  <RevokeClubRole
                    clubName={club.clubName}
                    grantId={club.grantId}
                    name={name}
                    organizationId={club.organizationId}
                    roleName={clubDirectorRoleLabels[club.role as ClubRole] ?? club.role}
                  />
                ) : null}
              </Fact>
            ))}
          </ul>
        )}
        {hasAccount && person.accountEmail ? <AddClubRole accountEmail={person.accountEmail} clubs={clubOptions} limitedRoles={limitedRoles} name={name} /> : null}
      </section>

      {scope === "full" ? (
        <section aria-labelledby="people-account" className={styles.box}>
          <h2 id="people-account">Account</h2>
          <p className={styles.lead}>Login identity: how this person signs in, and who they are to the system.</p>
          <p className="field-help" style={{ margin: "4px 0 0" }}>
            Reset two-step sign-in when someone loses their phone: their authenticator and passkeys are removed, they&apos;re
            signed out, and they set it up again at their next sign-in. Nobody can turn it off themselves.
          </p>
          <p className="field-help" style={{ margin: "4px 0 0" }}>
            Forgotten passwords are reset by the person with &ldquo;Forgot password&rdquo;. Every action here is recorded.
          </p>
          <ul className={styles.facts}>
            {person.staff ? (
              <>
                <Fact label="Staff login">
                  <Chip tone={person.staff.signInDisabled ? "coral" : person.staff.status === "ACTIVE" ? "green" : "gold"}>
                    {person.staff.signInDisabled ? "Sign-in off" : person.staff.status === "ACTIVE" ? "Active" : "Not activated"}
                  </Chip>
                </Fact>
                <Fact label="Staff two-step sign-in">
                  {person.staff.secondStepHeld ? <Chip tone="coral">Waiting for a two-step reset</Chip> : person.staff.twoStep}
                </Fact>
                <Fact label="Staff last sign-in">{when(person.staff.lastSignedInAt)}</Fact>
              </>
            ) : null}
            {person.account ? (
              <>
                <Fact label="Website account">
                  <Chip tone={person.account.signInDisabled ? "coral" : person.account.status === "ACTIVE" ? "green" : "gold"}>
                    {person.account.signInDisabled ? "Sign-in off" : person.account.status === "ACTIVE" ? "Active" : "Not verified"}
                  </Chip>
                </Fact>
                <Fact label="Email verified">{person.account.emailVerified ? "Yes" : "No"}</Fact>
                <Fact label="Website two-step sign-in">{person.account.twoStep}</Fact>
                <Fact label="Website last sign-in">{when(person.account.lastSignedInAt)}</Fact>
              </>
            ) : null}
            <Fact label="Linked">
              {hasStaff && hasAccount ? "Staff login and website account are linked" : hasStaff ? "No website account linked" : "No staff login linked"}
            </Fact>
          </ul>
          <AccountActions
            account={person.account && person.accountId && person.accountEmail
              ? { id: person.accountId, email: person.accountEmail, emailVerified: person.account.emailVerified, twoStepOn: person.account.twoStep === "On" }
              : null}
            isSelf={isSelf}
            linkedEmailChangesTogether={linkedEmailChangesTogether}
            staff={person.staff && person.staffId && person.staffEmail
              ? {
                id: person.staffId,
                email: person.staffEmail,
                displayName: person.staff.displayName,
                jobTitle: person.staff.jobTitle,
                phone: person.staff.phone,
                bio: person.staff.bio,
                signInDisabled: person.staff.signInDisabled,
                twoStepOn: person.staff.twoStep !== "Not set up",
                secondStepHeld: person.staff.secondStepHeld,
              }
              : null}
          />
        </section>
      ) : null}
    </div>
  );
}
