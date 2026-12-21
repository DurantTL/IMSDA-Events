import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ColumnHeader } from "@/components/column-header";
import { AdminSectionHeaderFor } from "@/components/admin-section-header";
import { EmptyState } from "@/components/empty-state";
import { ListPager } from "@/components/list-pager";
import { SortOrderNote } from "@/components/list-sort";
import { StaffPageHeader } from "@/components/staff-page-header";
import { cardCell } from "@/components/table-card-labels";
import { paginate, parsePageParam } from "@/lib/pagination";
import { searchPageHref } from "@/lib/search-page-href";
import { serverSort, sortOrderText, sortRows, type SortKind, type SortValue } from "@/lib/list-sort";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { countNewResponses } from "@/modules/information-forms/response-review";
import { loadFormsHub } from "@/modules/forms-hub/load";
import { generalResponsesRows, type FormsHubRow } from "@/modules/forms-hub/rows";
import styles from "./responses.module.css";

export const metadata: Metadata = { title: "Responses" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const SORT_COLUMNS = ["form", "status", "responses", "last"] as const;
type SortColumn = typeof SORT_COLUMNS[number];
const accessors: Record<SortColumn, (row: FormsHubRow) => SortValue> = {
  form: (row) => row.name,
  status: (row) => row.statusLabel,
  responses: (row) => row.responseCount,
  last: (row) => row.lastResponseAt,
};
const sortLabels: Record<SortColumn, { label: string; kind: SortKind }> = {
  form: { label: "form", kind: "text" }, status: { label: "status", kind: "text" },
  responses: { label: "responses", kind: "number" }, last: { label: "last response", kind: "date" },
};

function formatDate(value: string | null) {
  if (!value) return "No responses yet";
  return formatInConferenceTime(value, { month: "short", day: "numeric", year: "numeric" });
}

/**
 * Every general information form with a direct link to its responses (#2218), the most recently answered first.
 * System administrators only. It reuses the All forms list, so it reads nothing new.
 */
export default async function AdminResponsesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (user.globalRole !== "SYSTEM_ADMIN") redirect("/no-access?from=system");
  const params = await searchParams;
  const page = typeof params.page === "string" ? params.page : undefined;
  const all = generalResponsesRows(await loadFormsHub());
  // The default is the list's own order: most recently answered first, forms with none last by name.
  const sorting = serverSort<SortColumn>("/admin/responses", params, SORT_COLUMNS, { key: null, dir: "asc" });
  const sorted = sorting.order.key ? sortRows(all, sorting.order.key, sorting.order.dir, accessors) : all;
  const slice = paginate(sorted, parsePageParam(page), PAGE_SIZE);
  // Per signed-in staff member (#2242): responses that came in since they last opened each form's responses.
  const formIdOf = (row: FormsHubRow) => row.id.replace(/^information:/, "");
  const newCounts = await countNewResponses(user.id, slice.items.map(formIdOf));

  return (
    <section className="page-stack">
      <AdminSectionHeaderFor path="/admin/responses" section="system" />
      <StaffPageHeader description="Open the answers to a general information form. Club forms and event information forms are reached from All forms and from each event." />
      <section className="panel">
        <ListPager hrefFor={(next) => searchPageHref("/admin/responses", params, next)} label="Response pages" noun="forms" nounOne="form" part="count" slice={slice} />
        {all.length === 0 ? (
          <EmptyState announce={false} title="No general forms yet" canCreate={false}>
            There are no general information forms yet. Make one under Information forms.
          </EmptyState>
        ) : (
          <div className="report-table-wrap">
            {sorting.order.key && <SortOrderNote>{sortOrderText(sortLabels[sorting.order.key].label, sorting.order.dir, sortLabels[sorting.order.key].kind)}</SortOrderNote>}
            <table role="table" className="report-table table-cards table-cards-wide">
              <caption className="sr-only">General information form responses, most recent first</caption>
              <thead role="rowgroup">
                <tr role="row"><ColumnHeader column="form" label="Form" sorting={sorting} /><ColumnHeader column="status" label="Status" sorting={sorting} /><ColumnHeader column="responses" label="Responses" sorting={sorting} /><th role="columnheader" scope="col">New for you</th><ColumnHeader column="last" label="Last response" sorting={sorting} /><th role="columnheader" scope="col"><span className="sr-only">View responses</span></th></tr>
              </thead>
              <tbody role="rowgroup">
                {slice.items.map((row) => (
                  <tr role="row" key={row.id}>
                    <th role="rowheader" scope="row">{row.name}</th>
                    <td {...cardCell("Status")}>{row.statusLabel}</td>
                    <td {...cardCell("Responses")}>{row.responseCount}</td>
                    <td {...cardCell("New for you")}>{newCounts.get(formIdOf(row)) ?? 0}</td>
                    <td {...cardCell("Last response")}>{formatDate(row.lastResponseAt)}</td>
                    <td {...cardCell(null)}>
                      <Link className={`secondary-button ${styles.open}`} href={row.responsesHref}>View responses<span className="sr-only"> for {row.name}</span></Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ListPager hrefFor={(next) => searchPageHref("/admin/responses", params, next)} label="Response pages" part="pages" slice={slice} />
      </section>
    </section>
  );
}
