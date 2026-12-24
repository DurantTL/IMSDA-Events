import { clubFormsNothingYet } from "@/modules/club-forms/forms-page-empty";
import type { Metadata } from "next";
import { ClubSetupHelp } from "@/components/role-setup-help";
import Link from "next/link";
import { FileText } from "lucide-react";
import styles from "@/components/club-forms-lists.module.css";
import { CopyApplicationLink } from "@/components/copy-application-link";
import { GetFilterForm } from "@/components/get-filter-form";
import { EmptyState } from "@/components/empty-state";
import { ClubFormsStatus } from "@/components/club-forms-status";
import { SendClubFormLink, StartClubFormsYearButton } from "@/components/club-forms-actions";
import { ClubFormsGettingStarted } from "@/components/club-forms-getting-started";
import { ClubOutingsSection } from "@/components/club-outings-section";
import { ClubMadeFormsSection } from "@/components/club-made-forms-section";
import { ClubFormLinksTable, CollapsibleList, FilledFormsList, PastYearsSection } from "@/components/club-forms-lists";
import { getServerEnv } from "@/lib/env";
import { groupClubFormsByFillMode, openApplicationUrl } from "@/modules/club-forms/open-applications-domain";
import { clubLeaderViewerFromAccess } from "@/modules/club-forms/access";
import { actsThroughUnionRole, CLUB_FORM_LINK_DEFAULT_DAYS, isClubFormsRole, UNION_CANNOT_FILL_MESSAGE } from "@/modules/club-forms/domain";
import { listClubFormLinks } from "@/modules/club-forms/links";
import { madeFormsViewerFromAccess } from "@/modules/club-made-forms/access";
import { groupMadeFormsByYear } from "@/modules/club-made-forms/past-years";
import { hasUnmovedMadeForms } from "@/modules/club-made-forms/year-state";
import { listMadeForms } from "@/modules/club-made-forms/repository";
import { getOutingSlipAvailability, listOutings } from "@/modules/club-forms/outings";
import { groupClubFormsByYear, showStartNewYear } from "@/modules/club-forms/past-years-domain";
import { getClubFormsYearState } from "@/modules/club-forms/year-start";
import { getRequiredFormsStatus } from "@/modules/club-forms/required";
import { requirementSummary } from "@/modules/club-forms/required-domain";
import { listRosterChoices, listSubmissionsForViewer } from "@/modules/club-forms/submissions";
import { listClubFormKeysWithPrivateFields, listEnabledClubFormTemplates } from "@/modules/club-forms/templates";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { clubAccessClosed } from "@/components/club-access-closed";

export const metadata: Metadata = { title: "Forms" };
export const dynamic = "force-dynamic";

/**
 * A club's forms (#610): the forms the conference has turned on, filling one
 * in for a member, sending a single-use private link, and the club's filled
 * forms by form and by member. Only the club's director and deputy see it.
 */
export default async function ClubFormsPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string }>;
  searchParams: Promise<{ member?: string; draftDeleted?: string; deleted?: string }>;
}) {
  const [{ organizationId }, { member, draftDeleted, deleted }] = await Promise.all([params, searchParams]);
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (!isClubFormsRole(access.club.role)) {
    return (
      <>
        <p className="public-manage-empty">Club forms are kept by the club&apos;s director and deputy.</p>
        <ClubSetupHelp base={`/account/clubs/${organizationId}`} context="club forms" id="forms-role" />
      </>
    );
  }
  const viewer = clubLeaderViewerFromAccess(access);
  const clubYear = clubYearFor(new Date());
  // Club-made forms (#2098) are the club's own: staff acting as the director get a plain refusal, never the list.
  const made = madeFormsViewerFromAccess(access);
  const [templates, rosterMembers, allSubmissions, allLinks, requiredStatus, yearState, outings, slip, madeForms] = await Promise.all([
    listEnabledClubFormTemplates(access.club.clubKind),
    listRosterChoices(organizationId),
    listSubmissionsForViewer(viewer, member ? { rosterMemberId: member } : {}),
    listClubFormLinks(viewer, organizationId),
    getRequiredFormsStatus(clubYear, [organizationId]),
    getClubFormsYearState(viewer, organizationId, clubYear),
    listOutings(viewer, organizationId),
    getOutingSlipAvailability(),
    "viewer" in made ? listMadeForms(made.viewer, organizationId) : Promise.resolve([]),
  ]);
  // Acting as director through the Union Admin role (#2365): forms with private answers can't be filled in.
  const cannotFill = new Set(actsThroughUnionRole(viewer) ? await listClubFormKeysWithPrivateFields() : []);
  // "Start the new year" also shows when only club-made forms are from earlier years (#2099).
  const madeHasEarlierYears = "viewer" in made && await hasUnmovedMadeForms(made.viewer, organizationId, clubYear, yearState.startedClubYear);
  const { currentLinks: links, currentSubmissions: submissions, pastYears } = groupClubFormsByYear({
    links: allLinks,
    submissions: allSubmissions,
    startedClubYear: yearState.startedClubYear,
  });
  // Club-made forms follow "Start the new year" too (#2099): earlier-year forms are listed under Past years.
  const { current: currentMadeForms, pastYears: madePastYears } = groupMadeFormsByYear(madeForms, yearState.startedClubYear);
  const requiredItems = requiredStatus[0]?.items ?? [];
  const fillModeByKey = new Map(templates.map((template) => [template.key, template.fillMode]));
  const base = `/account/clubs/${organizationId}/forms`;
  const { families, club: clubForms } = groupClubFormsByFillMode(templates);
  // A brand-new club has none of the four lists: show one "Getting started" box instead of separate empty boxes.
  const nothingYet = clubFormsNothingYet({
    templateCount: templates.length,
    slipEnabled: slip.enabled,
    outingCount: outings.length,
    madeFormCount: madeForms.length,
    madeFormsRefused: "refused" in made && Boolean(made.refused),
    submissionCount: allSubmissions.length,
    linkCount: allLinks.length,
  });

  return (
    <>
      <section className="public-manage-card club-forms-intro">
        <p className="public-registration-eyebrow">Club forms</p>
        <h2>Forms for your club&apos;s files</h2>
        <p>
          Send a private link so a parent or staff person can fill a form in themselves, or fill in the club&apos;s own forms
          directly. These files can hold health, conduct and contact details, so only your club&apos;s director
          and deputy and the conference office can open them.
        </p>
        <ClubFormsStatus />
        {cannotFill.size > 0 && <p className="inline-notice" role="status">Some forms have no &quot;Fill in&quot; button. {UNION_CANNOT_FILL_MESSAGE}</p>}
        {draftDeleted === "1" && <p className="inline-notice success" role="status" data-testid="made-form-draft-deleted">Draft deleted.</p>}
        {deleted === "form" && <p className="inline-notice success" role="status" data-testid="made-form-deleted">Form deleted.</p>}
        {deleted === "outing" && <p className="inline-notice success" role="status" data-testid="outing-deleted">Outing deleted.</p>}
      </section>

      {requiredItems.length > 0 && (
        <section aria-labelledby="club-forms-required" className="public-manage-card club-forms-required" data-testid="required-forms">
          <h2 id="club-forms-required">Required forms for {clubYear}</h2>
          <p className="field-help">The conference requires these. A form counts as done when a submitted entry exists for the club year.</p>
          <ul className="club-forms-required-list">
            {requiredItems.map((item) => {
              const open = fillModeByKey.get(item.templateKey) === "OPEN_APPLICATION";
              return (
                <li key={item.templateKey} data-required-form={item.templateKey}>
                  <div className="club-forms-required-head">
                    <strong>{item.name}</strong>
                    <span className={`status-chip ${item.status === "MISSING" ? "gold" : "green"}`}>{item.status === "MISSING" ? "Missing" : "Done"}</span>
                  </div>
                  <p className="field-help">{requirementSummary(item.requirement, item.roles)}</p>
                  {item.requirement === "ONCE_PER_CLUB_YEAR" && item.status === "MISSING" && !open && (
                    <div className="club-form-template-actions">
                      {cannotFill.has(item.templateKey) ? null : <Link className="primary-button" href={`${base}/${item.templateKey}/new`}><FileText aria-hidden="true" size={14} /> Fill in</Link>}
                      <SendClubFormLink
                        defaultDays={CLUB_FORM_LINK_DEFAULT_DAYS}
                        formName={item.name}
                        organizationId={organizationId}
                        rosterMembers={rosterMembers}
                        templateKey={item.templateKey}
                      />
                    </div>
                  )}
                  {item.requirement === "PER_ROLE_MEMBER_YEAR" && (
                    item.missingMembers.length === 0
                      ? <p className="field-help">All {item.memberCount} {item.memberCount === 1 ? "member has" : "members have"} one.</p>
                      : (
                        <>
                          <p className="field-help" data-testid="missing-members-count">{item.missingMembers.length} of {item.memberCount} {item.memberCount === 1 ? "member is" : "members are"} missing this form:</p>
                          <ul className="club-forms-required-members">
                            {item.missingMembers.map((missing) => (
                              <li key={missing.id}>
                                <span translate="no">{missing.name}</span>
                                {!open && (
                                  <SendClubFormLink
                                    defaultDays={CLUB_FORM_LINK_DEFAULT_DAYS}
                                    defaultRosterMemberId={missing.id}
                                    formName={item.name}
                                    organizationId={organizationId}
                                    rosterMembers={[{ id: missing.id, name: missing.name }]}
                                    templateKey={item.templateKey}
                                    triggerLabel={<>Send link<span className="sr-only"> to {missing.name} for {item.name}</span></>}
                                  />
                                )}
                              </li>
                            ))}
                          </ul>
                        </>
                      )
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {showStartNewYear({ ...yearState, hasEarlierYears: yearState.hasEarlierYears || madeHasEarlierYears }) && (
        <section aria-labelledby="club-forms-start-year" className="public-manage-card" data-testid="start-new-year">
          <h2 id="club-forms-start-year">Start the new year</h2>
          <p className={`field-help ${styles.startYearHelp}`}>Move forms from earlier club years into Past years. Nothing is deleted.</p>
          <StartClubFormsYearButton organizationId={organizationId} />
        </section>
      )}

      {nothingYet ? <ClubFormsGettingStarted base={base} /> : null}

      {!nothingYet && templates.length === 0 ? (
        <EmptyState className="empty-state panel" icon={<FileText aria-hidden="true" size={26} />} title="No forms are available yet">The conference turns each form on when it is needed.</EmptyState>
      ) : null}
      {templates.length === 0 ? (
        <ClubSetupHelp base={`/account/clubs/${organizationId}`} context="club forms" id="forms-none" />
      ) : null}

      {!nothingYet && <ClubOutingsSection base={base} outings={outings} slipEnabled={slip.enabled} />}

      {!nothingYet && <ClubMadeFormsSection base={base} forms={currentMadeForms} organizationId={organizationId} pastYears={madePastYears} refused={"refused" in made ? made.refused : undefined} />}

      {(families.length > 0 || links.length > 0) && (
        <section aria-labelledby="club-forms-families" className="club-form-group">
          <h2 id="club-forms-families">Forms for families and individuals: send a link</h2>
          <p className="field-help">A parent, member, staff member or recommender fills these in through a private link you send. You can fill one in yourself too.</p>
          {families.length > 0 && (
          <CollapsibleList count={`${families.length} ${families.length === 1 ? "form" : "forms"}`} label="Family forms">
          {families.map((template) => (
            <section className="public-manage-card club-form-template" key={template.key}>
              <div>
                <h3>{template.name}</h3>
                <p className="field-help">{template.description}</p>
              </div>
              <div className="club-form-template-actions">
                <SendClubFormLink
                  defaultDays={CLUB_FORM_LINK_DEFAULT_DAYS}
                  formName={template.name}
                  organizationId={organizationId}
                  primary
                  rosterMembers={rosterMembers}
                  templateKey={template.key}
                />
                {cannotFill.has(template.key) ? null : (
                  <Link className="secondary-button" href={`${base}/${template.key}/new`}>
                    <FileText aria-hidden="true" size={14} /> Fill in
                  </Link>
                )}
              </div>
            </section>
          ))}
          </CollapsibleList>
          )}
          {links.length > 0 && (
            <section className="public-manage-card">
              <h3>Private links you sent</h3>
              <p className="field-help">A link works once. After it is used, the form appears under Filled forms.</p>
              <ClubFormLinksTable base={base} links={links} organizationId={organizationId} />
            </section>
          )}
        </section>
      )}

      {clubForms.length > 0 && (
        <section aria-labelledby="club-forms-club" className="club-form-group">
          <h2 id="club-forms-club">Club forms: the club fills these in</h2>
          <p className="field-help">You fill these in directly, whenever they are needed. You can still send a link for one if someone else should fill it in.</p>
          <CollapsibleList count={`${clubForms.length} ${clubForms.length === 1 ? "form" : "forms"}`} label="Club forms">
          {clubForms.map((template) => (
            <section className="public-manage-card club-form-template" key={template.key}>
              <div>
                <h3>{template.name}</h3>
                <p className="field-help">{template.description}</p>
                {template.fillMode === "OPEN_APPLICATION" && (
                  <p className="field-help">Anyone with the application link can apply and pick your club. Applications for your club are listed under Filled forms.</p>
                )}
              </div>
              {template.fillMode === "OPEN_APPLICATION" ? (
                <div className="club-form-template-actions">
                  <CopyApplicationLink url={openApplicationUrl(getServerEnv().APP_BASE_URL, template.key)} />
                </div>
              ) : (
                <div className="club-form-template-actions">
                  {cannotFill.has(template.key) ? null : (
                    <Link className="primary-button" href={`${base}/${template.key}/new`}>
                      <FileText aria-hidden="true" size={14} /> Fill in
                    </Link>
                  )}
                  <SendClubFormLink
                    defaultDays={CLUB_FORM_LINK_DEFAULT_DAYS}
                    formName={template.name}
                    organizationId={organizationId}
                    rosterMembers={rosterMembers}
                    templateKey={template.key}
                  />
                </div>
              )}
            </section>
          ))}
          </CollapsibleList>
        </section>
      )}

      <section className="public-manage-card">
        <FilledFormsList base={base} organizationId={organizationId} empty={<EmptyState className="empty-state panel" headingLevel={4} icon={<FileText aria-hidden="true" size={26} />} title="No forms filled in yet">Forms you fill in or receive by private link will be listed here.</EmptyState>} filter={rosterMembers.length > 0 && (
          <GetFilterForm action={base} className="club-form-filter">
            <label>
              Show forms for
              <select defaultValue={member ?? ""} name="member">
                <option value="">Everyone</option>
                {rosterMembers.map((choice) => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
              </select>
            </label>
            <button className="secondary-button" type="submit">Show</button>
          </GetFilterForm>
        )} submissions={submissions} />
      </section>

      {pastYears.length > 0 && <PastYearsSection base={base} organizationId={organizationId} years={pastYears} />}
    </>
  );
}
