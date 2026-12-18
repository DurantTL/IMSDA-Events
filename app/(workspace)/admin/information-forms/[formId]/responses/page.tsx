import { staffPageTitles } from "@/components/staff-navigation";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { InformationFormResponsesView } from "@/components/information-form-responses-view";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { getCurrentSession } from "@/modules/access/current-session";
import { loadInformationFormResponsesPage } from "@/modules/information-forms/responses-page";
import { parseResponseFilters, parseResponsesView, responsesHref } from "@/modules/information-forms/response-filters";
import { informationFormPageViews } from "@/components/form-page-views";
import { generalInformationConfig } from "@/components/registration-builder/information-mode";
import { parseFormsHubReturn } from "@/modules/forms-hub/return";
import { AdminSectionHeaderFor } from "@/components/admin-section-header";

export const metadata: Metadata = { title: staffPageTitles.formResponses };
export const dynamic = "force-dynamic";

/** The responses of a general information form (#1150): system administrators only, like the general form APIs. */
export default async function GeneralInformationFormResponsesPage({ params, searchParams }: {
  params: Promise<{ formId: string }>;
  searchParams: Promise<{ response?: string; cursor?: string; returnTo?: string; q?: string; from?: string; to?: string; handled?: string; view?: string }>;
}) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (user.globalRole !== "SYSTEM_ADMIN") redirect("/no-access?from=system");
  const { formId } = await params;
  const { response, cursor, returnTo, q, from, to, handled, view: viewParam } = await searchParams;
  const filters = parseResponseFilters({ q, from, to, handled });
  const view = parseResponsesView(viewParam);
  // "Back to All forms" only when the address came from the All forms list; it grants nothing (#1571).
  const hubBack = parseFormsHubReturn(returnTo);
  const keep = hubBack ? `returnTo=${encodeURIComponent(hubBack.href)}` : "";
  const data = await loadInformationFormResponsesPage({ scope: "GENERAL" }, formId, { responseId: response, cursor, filters, view, viewerUserId: user.id });
  if (!data) notFound();
  const base = `/admin/information-forms/${encodeURIComponent(formId)}/responses`;
  const withKeep = keep ? `${base}?${keep}` : base;
  return (
    <>
    <AdminSectionHeaderFor back={hubBack ?? undefined} path={`/admin/information-forms/${formId}/responses`} section="system" />
    <InformationFormResponsesView
      views={informationFormPageViews(generalInformationConfig(), formId, "responses")}
      closeHref={responsesHref(withKeep, filters, { view })}
      clearHref={responsesHref(withKeep, { q: "", from: "", to: "" }, { view })}
      filters={filters}
      view={view}
      summary={data.summary}
      allTotal={data.allTotal}
      searchCapped={data.searchCapped}
      formAction={base}
      hiddenParams={hubBack ? { returnTo: hubBack.href } : {}}
      viewHref={(next) => responsesHref(withKeep, filters, { view: next })}
      previousHref={data.selected?.previousId ? responsesHref(withKeep, filters, { view, response: data.selected.previousId }) : null}
      followingHref={data.selected?.nextId ? responsesHref(withKeep, filters, { view, response: data.selected.nextId }) : null}
      newSinceLastViewed={data.newSinceLastViewed}
      reviewHref={(id) => `/api/admin/information-forms/${encodeURIComponent(formId)}/responses/${encodeURIComponent(id)}/review`}
      exportHref={`/api/admin/information-forms/${encodeURIComponent(formId)}/responses/export`}
      membersExportHref={data.hasMemberList ? `/api/admin/information-forms/${encodeURIComponent(formId)}/responses/export?format=members` : undefined}
      formName={data.name}
      nextHref={data.nextCursor ? responsesHref(withKeep, filters, { view, cursor: data.nextCursor }) : null}
      rowHref={(id) => responsesHref(withKeep, filters, { view, response: id })}
      rows={data.rows}
      selected={data.selected}
      total={data.total}
    />
    </>
  );
}
