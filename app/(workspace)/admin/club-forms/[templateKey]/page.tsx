import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { BuilderPhoneNotice } from "@/components/builder-phone-notice";
import { ClubFormBuilder } from "@/components/club-form-builder";
import { ClubFormAlertRecipients } from "@/components/club-form-alert-recipients";
import { ClubFormDraftDiscard } from "@/components/club-form-draft-discard";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { ADVENTURER_ONLY_NOTE, clubFormOnlyClubKind } from "@/modules/club-forms/definitions";
import { getClubFormBuilderView } from "@/modules/club-forms/builder";
import { STALE_DRAFT_MESSAGE } from "@/modules/club-forms/builder-messages";
import { ClubFormError } from "@/modules/club-forms/errors";
import { parseFormsHubReturn } from "@/modules/forms-hub/return";
import { AdminPageHeader } from "@/components/admin-page-header";
import { DetailPage } from "@/components/page-templates/detail-page";

export const metadata: Metadata = { title: "Club form builder" };
export const dynamic = "force-dynamic";

/**
 * The club form builder (#712). System administrators only, checked here and
 * again on every route the builder calls. It shows the form's definition and
 * never a submission or an answer.
 */
export default async function ClubFormBuilderPage({ params, searchParams }: { params: Promise<{ templateKey: string }>; searchParams?: Promise<{ returnTo?: string }> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  const { templateKey } = await params;
  // "Back to All forms" only when the address came from the All forms list; it grants nothing (#1571).
  // Only a system administrator can open All forms, so only they get the link back to it (#1571).
  const hubBack = user.globalRole === "SYSTEM_ADMIN" ? parseFormsHubReturn((await searchParams)?.returnTo) : null;
  const view = await getClubFormBuilderView(templateKey).catch((error: unknown) => {
    if (error instanceof ClubFormError && error.code === "TEMPLATE_NOT_FOUND") return null;
    throw error;
  });
  if (!view) notFound();

  const draftLine = view.draftUnreadable
    ? "A saved draft cannot be read; discard it."
    : view.draftStale
      ? `Draft is stale (started on version ${view.draftBaseVersion ?? "?"}); discard it.`
      : view.draft !== null
        ? `Draft saved, started on version ${view.draftBaseVersion ?? view.version}, not published yet.`
        : "No draft.";

  return (
    <>
    <AdminPageHeader back={hubBack ?? undefined} path={`/admin/club-forms/${templateKey}`} />
    <DetailPage
      header={{ title: view.published.name }}
      notices={(
        <p className="inline-notice" role="status">
          Changes are saved as a draft. Publishing creates a new version for new fills. Forms already filled in keep the
          version they were filled in on. A field that was ever sensitive or a birth date keeps that setting for good; hide it
          from new forms instead of deleting it.
        </p>
      )}
    >
      <section aria-labelledby="club-form-status-heading" className="panel">
        <h2 id="club-form-status-heading">Form status</h2>
        <ul>
          <li>Status: {view.enabled ? "On" : "Off"}</li>
          <li>Published version: {view.version}</li>
          <li>{draftLine}</li>
          <li>Forms filled in: {view.submissionCount}</li>
        </ul>
        <p className="quiet-copy">Who fills it in and whether it is required are set on the <Link href="/admin/club-forms">Club forms list</Link>.</p>
      </section>
      {clubFormOnlyClubKind(view.key) === "ADVENTURER" && <p className="field-help">{ADVENTURER_ONLY_NOTE}</p>}
      {view.customized && <p className="field-help">Edited in the app; code updates no longer apply to this form.</p>}
      {view.draftStale && (
        <ClubFormDraftDiscard
          message={`This draft was started on version ${view.draftBaseVersion ?? "?"}, but the form is now on version ${view.version}. ${STALE_DRAFT_MESSAGE}`}
          templateKey={view.key}
        />
      )}
      {user.globalRole === "SYSTEM_ADMIN"
        ? <ClubFormAlertRecipients initialEmails={view.alertRecipients} key={`${view.key}-${view.alertRecipients.join(",")}`} templateKey={view.key} />
        : <p className="inline-notice" role="status">Who is emailed when this form is submitted is set by a system administrator.</p>}
      <BuilderPhoneNotice backHref={hubBack?.href ?? "/admin/club-forms"} backLabel={hubBack?.label ?? "Back to club forms"} builderName="club form builder" />
      <div className="builder-phone-hidden">
        {view.draftUnreadable ? (
          <ClubFormDraftDiscard templateKey={view.key} />
        ) : view.needsSync ? (
          <div className="inline-notice error" role="alert">
            This form is behind the code and needs a sync first. Use Sync templates on the <Link href="/admin/club-forms">Club forms page</Link>, then reload this page.
            {(view.draft !== null || view.draftBaseVersion !== null) && <ClubFormDraftDiscard templateKey={view.key} />}
          </div>
        ) : (
          <ClubFormBuilder
            draftUpdatedAt={view.draftUpdatedAt}
            draftWarnings={view.draftWarnings}
            enabled={view.enabled}
            hasDraft={view.draft !== null}
            initial={view.draft ?? view.published}
            key={`${view.key}-${view.version}-${view.draftUpdatedAt ?? "published"}`}
            lockedBirthDateKeys={view.lockedBirthDateKeys}
            lockedSensitiveKeys={view.lockedSensitiveKeys}
            plainByDecisionKeys={view.plainByDecisionKeys}
            publishedKeys={view.published.definition.sections.flatMap((section) => section.fields.map((field) => field.key))}
            submissionCount={view.submissionCount}
            templateKey={view.key}
            version={view.version}
            versions={view.versions}
          />
        )}
      </div>
    </DetailPage>
    </>
  );
}
