import { ExportLink } from "@/components/export-link";
import Link from "next/link";
import { Download, Search } from "lucide-react";
import { cardCell } from "@/components/table-card-labels";
import { DetailPage } from "@/components/page-templates/detail-page";
import { staffPageTitles } from "@/components/staff-navigation";
import { StaffViewStrip } from "@/components/staff-view-strip";
import { SearchAsYouTypeForm, SearchResultStatus } from "@/components/search-as-you-type";
import type { RowView } from "@/components/staff-tab-row-model";
import { ResponseReviewControls } from "@/components/information-form-response-review";
import type { LabelledAnswer, ResponseReview, ResponseSignature } from "@/modules/information-forms/responses";
import { answerText, hasResponseFilters, RESPONSE_READ_LIMIT, NO_RESPONSE_FILTERS, responsesHref, type QuestionSummary, type ResponseFilters, type ResponsesView } from "@/modules/information-forms/response-filters";
import styles from "./information-form-responses.module.css";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";

export type ResponseRowView = {
  id: string;
  versionNumber: number;
  submittedAt: Date;
  signedIn: boolean;
  answers: LabelledAnswer[];
  review: ResponseReview;
  /** Evidence kept for the signature questions on this response; only the single-response page loads it. */
  signatures?: ResponseSignature[];
};

function when(value: Date) {
  return formatInConferenceTime(value, { dateStyle: "medium", timeStyle: "short" });
}

export { answerText };

function clip(text: string, length = 140) {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

/** One column per question, in the order the questions first appear (newest responses first). */
export function responseColumns(rows: ResponseRowView[]) {
  const columns = new Map<string, string>();
  for (const row of rows) for (const answer of row.answers) if (!columns.has(answer.key)) columns.set(answer.key, answer.label);
  return [...columns].map(([key, label]) => ({ key, label }));
}

/**
 * The staff responses view of one information form (#1150), shared by the system-admin page (general forms) and the
 * event page (MANAGE_FORMS). The caller has already authorized the viewer and loaded the data through the module's
 * target-scoped queries; nothing here reads data itself.
 */
export function InformationFormResponsesView({ views, back, formName, total, allTotal, searchCapped = false, rows, selected, exportHref, membersExportHref, rowHref, closeHref, nextHref, filters = NO_RESPONSE_FILTERS, view = "table", summary = null, formAction, hiddenParams = {}, clearHref, viewHref, previousHref = null, followingHref = null, reviewHref, newSinceLastViewed = null }: {
  /** The form's pages (#1572), with Responses current; the page builds them from its scope. */
  views: readonly RowView[];
  /** The one back link. The admin page passes none: its section header draws it. */
  back?: { href: string; label: string } | undefined;
  formName: string;
  total: number;
  rows: ResponseRowView[];
  selected: ResponseRowView | null;
  exportHref: string;
  /** Set when the form has a member list: a CSV with one row per member. */
  membersExportHref?: string | undefined;
  rowHref: (id: string) => string;
  closeHref: string;
  nextHref: string | null;
  /** The search and dates in the address (#2219); they narrow the table, the summary, the count and the CSV. */
  filters?: ResponseFilters;
  /** What the form has in all, so a filtered count can say "3 of 40". */
  allTotal?: number;
  /** True when a search read only the newest responses in range, so older matches may be missing. */
  searchCapped?: boolean;
  view?: ResponsesView;
  summary?: ResponsesSummaryData | null;
  /** The page's own path and the params its search form must keep (event, form, view). Without it there is no search form. */
  formAction?: string;
  hiddenParams?: Record<string, string>;
  clearHref?: string;
  viewHref?: (view: ResponsesView) => string;
  /** The response just before and after the open one, in the filtered order. */
  previousHref?: string | null;
  followingHref?: string | null;
  /** The staff review route for a response (#2242); without it the tick and note are not shown. */
  reviewHref?: (id: string) => string;
  /** Responses that came in since this staff member last opened the page (#2242); null when it is not known. */
  newSinceLastViewed?: number | null;
}) {
  const filtered = hasResponseFilters(filters);
  const everything = allTotal ?? total;
  const columns = responseColumns(rows);
  return (
    <DetailPage
      header={{
        title: staffPageTitles.formResponses,
        description: `${formName}: answers sent through the form's public link.`,
        ...(back ? { back } : {}),
        ...(total > 0 ? { primary: <ExportLink className="secondary-button information-form-download" href={responsesHref(exportHref, filters)}><Download aria-hidden="true" size={16} /> Download CSV</ExportLink> } : {}),
        ...(total > 0 && membersExportHref ? { secondary: <ExportLink className="secondary-button information-form-download" href={responsesHref(membersExportHref, filters)}><Download aria-hidden="true" size={16} /> Download members CSV</ExportLink> } : {}),
        below: <StaffViewStrip label="Form pages" views={views} />,
      }}
    >
      <section className="panel">
        {newSinceLastViewed !== null && (
          <p className={newSinceLastViewed > 0 ? styles.newBadge : styles.note} role="status">
            {newSinceLastViewed > 0 ? `${newSinceLastViewed.toLocaleString("en-US")} new since you last viewed` : "No new responses since you last viewed."}
          </p>
        )}
        <h2 className="information-form-count">{filtered ? `${total.toLocaleString("en-US")} of ${everything.toLocaleString("en-US")} responses` : `${total.toLocaleString("en-US")} ${total === 1 ? "response" : "responses"}`}</h2>
        {formAction && everything > 0 && (
          <>
            <SearchAsYouTypeForm action={formAction} className={styles.filters} resetParams={["cursor", "response"]} role="search">
              {Object.entries(hiddenParams).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
              {view === "summary" && <input type="hidden" name="view" value="summary" />}
              <label className={styles.field}>Search answers
                <span className={`search-field ${styles.searchBox}`}>
                  <Search aria-hidden="true" size={16} />
                  <input autoComplete="off" defaultValue={filters.q} maxLength={80} name="q" type="search" />
                </span>
              </label>
              <label className={styles.field}>From
                <input defaultValue={filters.from} name="from" type="date" />
              </label>
              <label className={styles.field}>To
                <input defaultValue={filters.to} name="to" type="date" />
              </label>
              <label className={styles.field}>Handled
                <select defaultValue={filters.handled ?? ""} name="handled">
                  <option value="">All responses</option>
                  <option value="open">Not handled</option>
                  <option value="done">Handled</option>
                </select>
              </label>
              <div className={styles.actions}>
                <button className="primary-button" type="submit">Apply</button>
                {filtered && clearHref ? <Link className="secondary-button" href={clearHref} scroll={false}>Clear filters</Link> : null}
              </div>
            </SearchAsYouTypeForm>
            <SearchResultStatus message={`${total} ${total === 1 ? "response" : "responses"} found`} />
          </>
        )}
        {searchCapped && <p className={styles.note} role="note">{`Searched the newest ${RESPONSE_READ_LIMIT.toLocaleString("en-US")} responses in this date range; narrow the dates to search older ones.`}</p>}
        {viewHref && everything > 0 && (
          <div className={styles.views}>
            <StaffViewStrip label="Show responses as" choice views={[
              { key: "table", label: "Answers", href: viewHref("table"), current: view === "table" },
              { key: "summary", label: "Summary", href: viewHref("summary"), current: view === "summary" },
            ]} />
          </div>
        )}
        {selected && (
          <article className="information-form-response-detail" aria-label="One response">
            <header>
              <h3>{`Response from ${formatInConferenceTime(selected.submittedAt, { dateStyle: "medium", timeStyle: "short" })}`}</h3>
              <p className="quiet-copy">{`Form version ${selected.versionNumber} · ${selected.signedIn ? "Signed in" : "Not signed in"}`}</p>
            </header>
            {selected.answers.length === 0
              ? <p className="quiet-copy">No questions were answered.</p>
              : (
                <dl className="information-form-answers">
                  {selected.answers.map((answer) => (
                    <div key={answer.key}>
                      <dt>{answer.label}</dt>
                      <dd>{answerText(answer.value)}</dd>
                    </div>
                  ))}
                </dl>
              )}
            {selected.signatures && selected.signatures.length > 0 && (
              <section aria-label="Signature records">
                <h4>Signature records</h4>
                <ul className="quiet-copy">
                  {selected.signatures.map((signature) => (
                    <li key={`${signature.fieldLabel}-${signature.statementFingerprint}`}>
                      {`${signature.fieldLabel}: signed by `}<span translate="no">{signature.signerName}</span>{` on ${when(signature.signedAt)}. Statement fingerprint ${signature.statementFingerprint}.${signature.networkAddressRecorded ? " Network address kept on record." : ""}`}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {reviewHref && (
              <ResponseReviewControls
                key={selected.id}
                reviewHref={reviewHref(selected.id)}
                handled={selected.review.handled}
                handledLine={selected.review.handledAt ? `Handled${selected.review.handledByName ? ` by ${selected.review.handledByName}` : ""} on ${when(selected.review.handledAt)}.` : null}
                note={selected.review.note}
                noteLine={selected.review.noteUpdatedAt ? `Note last edited${selected.review.noteUpdatedByName ? ` by ${selected.review.noteUpdatedByName}` : ""} on ${when(selected.review.noteUpdatedAt)}.` : null}
              />
            )}
            <div className={styles.steps}>
              {previousHref ? <Link className="secondary-button" href={previousHref}>Previous response (newer)</Link> : null}
              {followingHref ? <Link className="secondary-button" href={followingHref}>Next response (older)</Link> : null}
              <Link className="secondary-button" href={closeHref}>Back to all responses</Link>
            </div>
          </article>
        )}
        {total === 0
          ? <p className={`quiet-copy ${styles.empty}`}>{filtered ? "No responses match these filters." : "No one has answered yet."}</p>
          : view === "summary" && summary
            ? <ResponsesSummary summary={summary} />
            : (
            <div className="report-table-wrap">
              <table role="table" className="report-table table-cards information-form-table">
                <caption className="sr-only">{`Responses to ${formName}, newest first`}</caption>
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">Submitted</th>
                    <th role="columnheader" scope="col">Follow-up</th>
                    {columns.map((column) => <th role="columnheader" scope="col" key={column.key}>{column.label}</th>)}
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {rows.map((row) => {
                    const byKey = new Map(row.answers.map((answer) => [answer.key, answer.value]));
                    return (
                      <tr role="row" key={row.id}>
                        <th role="rowheader" scope="row"><Link href={rowHref(row.id)}>{formatInConferenceTime(row.submittedAt, { dateStyle: "medium", timeStyle: "short" })}</Link></th>
                        <td {...cardCell("Follow-up")}>{row.review.handled ? "Handled" : "Not handled"}{row.review.note ? ", has a note" : ""}</td>
                        {columns.map((column) => <td {...cardCell(column.label)} key={column.key}>{clip(answerText(byKey.get(column.key)))}</td>)}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        {nextHref && view === "table" && <p><Link className="secondary-button" href={nextHref}>Older responses</Link></p>}
      </section>
    </DetailPage>
  );
}

export type ResponsesSummaryData = { total: number; read: number; capped: boolean; limit: number; questions: QuestionSummary[] };

/** Per question: how many answered, a bar and a count for each choice (text and percent, never color alone), or the latest answers. */
function ResponsesSummary({ summary }: { summary: ResponsesSummaryData }) {
  return (
    <section aria-label="Summary of answers">
      {summary.capped && <p className={styles.note} role="note">{`Counted the newest ${summary.read.toLocaleString("en-US")} of ${summary.total.toLocaleString("en-US")} responses. Narrow the dates to count the rest.`}</p>}
      {summary.questions.length === 0
        ? <p className="quiet-copy">No questions were answered.</p>
        : (
          <ul className={styles.questions}>
            {summary.questions.map((question) => (
              <li className={styles.question} key={question.key}>
                <h3 className={styles.questionTitle}>{question.label}</h3>
                <p className={styles.answered}>{`${question.answered.toLocaleString("en-US")} of ${summary.read.toLocaleString("en-US")} answered`}</p>
                {question.kind === "choice" && (
                  <>
                    <ul className={styles.choices}>
                      {question.choices.map((choice) => (
                        <li key={choice.value}>
                          <div className={styles.choiceLine}>
                            <span className={styles.choiceName}>{choice.value}</span>
                            <span className={styles.choiceCount}>{`${choice.count.toLocaleString("en-US")} (${choice.percent}%)`}</span>
                          </div>
                          <div className={styles.track} aria-hidden="true"><span className={styles.bar} style={{ width: `${choice.percent}%` }} /></div>
                        </li>
                      ))}
                    </ul>
                    {question.multiple && <p className={styles.answered}>People could pick more than one, so the percents can add to more than 100.</p>}
                  </>
                )}
                {question.kind === "text" && question.recent.length > 0 && (
                  <>
                    <p className={styles.answered}>{`Latest ${question.recent.length === 1 ? "answer" : `${question.recent.length} answers`}`}</p>
                    <ul className={styles.recent}>{question.recent.map((text, index) => <li key={`${index}-${text}`}>{text}</li>)}</ul>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
