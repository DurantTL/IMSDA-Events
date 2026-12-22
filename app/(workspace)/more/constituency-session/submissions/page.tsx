import type { Metadata } from "next";
import Link from "next/link";
import { AccessRestricted } from "@/components/access-restricted";
import { ConstituencyReviewActions } from "@/components/constituency-review-actions";
import { ConstituencySavedNotice } from "@/components/constituency-saved-notice";
import styles from "@/components/constituency-church.module.css";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";
import { cardCell } from "@/components/table-card-labels";
import { dateTimeInZone } from "@/lib/format-date-time";
import { formatPersonName } from "@/lib/person-name";
import { firstParam } from "@/lib/search-params";
import { allotmentSentence, majorFractionSentence } from "@/modules/constituency-session/church-domain";
import { getMajorFractionFrom, listReview } from "@/modules/constituency-session/church-repository";
import { submissionStatusLabels, submittableTypeLabels } from "@/modules/constituency-session/church-shared";
import { CONSTITUENCY_MODULE_KEY } from "@/modules/constituency-session/domain";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";

export const metadata: Metadata = { title: staffPageTitles.constituencySubmissions, robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const BASE = "/more/constituency-session/submissions";
const LIST = "/more/constituency-session";

const savedWords: Record<string, string> = {
  added: "Saved. The person is on the delegate list.",
  kept: "Saved. The list's row is kept as it is, and the submission is settled.",
  updated: "Saved. The list's row is updated, and the submission is settled.",
  declined: "Saved. The submission was not accepted.",
};

const resolutionWords: Record<string, string> = {
  ADDED: "Added to the list",
  KEPT_LIST_ROW: "Same person: the list's row was kept",
  UPDATED_LIST_ROW: "Same person: the list's row was updated",
};

/**
 * Review of the names churches sent (#2047, slice 4). Each waiting name is "submitted by church" and is not on the delegate list,
 * so it is not counted for check-in or quorum, until the office adds it. A name that looks like someone already on the list is shown
 * as a MATCH FOR REVIEW and is never merged by itself: the office says "same person" or "different person". System administrator
 * only, module on. Names and emails are personal data; this page has no public twin and the audit entries carry ids only.
 */
export default async function ConstituencySubmissionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const { event, user } = await resolveEventContext(firstParam(params.event));
  if (user.globalRole !== "SYSTEM_ADMIN") {
    return (
      <>
        <PageHeader title={staffPageTitles.constituencySubmissions} />
        <AccessRestricted title="Church submissions are restricted" detail="Delegate names and email addresses are limited to conference system administrators." whoToAsk="a system administrator" />
      </>
    );
  }
  const eventQuery = `event=${encodeURIComponent(event.id)}`;
  if (!(await isModuleEnabled(event.id, CONSTITUENCY_MODULE_KEY))) {
    return (
      <>
        <PageHeader description="Names churches sent for the conference constituency session." title={staffPageTitles.constituencySubmissions} />
        <section className="page-stack">
          <div className="panel page-stack">
            <p role="status">The constituency session is off for this event, so there are no church submissions here.</p>
            <Link className="secondary-button" href={`/more/features?${eventQuery}`}>Turn it on in Event features</Link>
          </div>
        </section>
      </>
    );
  }

  const [{ waiting, settled }, majorFractionFrom] = await Promise.all([listReview(event.id), getMajorFractionFrom(event.id)]);
  const pageHref = `${BASE}?${eventQuery}`;
  const savedKind = firstParam(params.saved);
  const savedNote = savedKind && Object.hasOwn(savedWords, savedKind) ? savedWords[savedKind] : "";
  const time = (value: Date | null) => dateTimeInZone(value?.toISOString() ?? null, event.timezone);

  return (
    <section className="page-stack">
      <PageHeader
        description="Names churches sent through their private links. Each one waits here until you add it to the delegate list or decline it. A name that matches someone already on the list is never merged by itself."
        title={staffPageTitles.constituencySubmissions}
      />

      <nav aria-label="Constituency session pages" className={styles.row}>
        <Link className="secondary-button" href={`${LIST}?${eventQuery}`}>Delegate list</Link>
        <Link className="secondary-button" href={`${LIST}/churches?${eventQuery}`}>Church setup</Link>
      </nav>

      <p className={styles.note}>{majorFractionSentence(majorFractionFrom)}</p>

      {savedNote && <ConstituencySavedNotice key={savedKind} message={savedNote} />}

      <section aria-labelledby="waiting-heading" className="page-stack">
        <h2 className={styles.sectionHeading} id="waiting-heading">Waiting for review ({waiting.length})</h2>
        {waiting.length === 0 && <EmptyState className="empty-state" title="Nothing waiting">When a church sends a name through its link, it appears here.</EmptyState>}
        <ul className={styles.entryList}>
          {waiting.map((row) => {
            const name = formatPersonName(row);
            return (
              <li className={styles.reviewCard} key={row.id}>
                <h3 translate="no">{name}</h3>
                <p className={styles.entryMeta}>
                  <span translate="no">{row.churchName}</span> · {submittableTypeLabels[row.delegateType]} · {submissionStatusLabels.SUBMITTED}, {time(row.submittedAt)}
                </p>
                <p className={styles.entryMeta}>Email: <span translate="no">{row.email ?? "Not given"}</span></p>
                <p className={styles.entryMeta}>{allotmentSentence(row.allotment)}{row.allotment.over ? " Over the allotment: check it with the church." : ""}</p>
                {row.matches.length > 0 && (
                  <div className={styles.matchBox} data-testid="constituency-match-for-review" role="group" aria-label={`Match for review: ${name}`}>
                    <p className={styles.matchTag}>MATCH FOR REVIEW</p>
                    <p>This may be someone already on the delegate list. Nothing is merged unless you say it is the same person.</p>
                    {row.matches.map((match) => (
                      <p key={match.delegateId}>
                        On the list: <span translate="no">{match.name}</span>, {match.typeLabel}, <span translate="no">{match.church}</span>. {match.reason}{match.sameType ? "" : " The list gives a different role."}
                      </p>
                    ))}
                  </div>
                )}
                <ConstituencyReviewActions
                  churchName={row.churchName}
                  eventId={event.id}
                  listHref={pageHref}
                  matches={row.matches.map((match) => ({ id: match.delegateId, label: `${match.name} (${match.typeLabel})` }))}
                  personName={name}
                  submissionId={row.id}
                />
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="settled-heading" className="page-stack">
        <h2 className={styles.sectionHeading} id="settled-heading">Settled</h2>
        {settled.length === 0
          ? <p className={styles.note}>Nothing has been settled yet.</p>
          : (
            <div className="table-scroll">
              <table className="report-table table-cards" role="table">
                <caption className="sr-only">Church submissions already settled</caption>
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">Name</th>
                    <th role="columnheader" scope="col">Church</th>
                    <th role="columnheader" scope="col">Role</th>
                    <th role="columnheader" scope="col">Result</th>
                    <th role="columnheader" scope="col">Settled</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {settled.map((row) => (
                    <tr key={row.id} role="row">
                      <th role="rowheader" scope="row"><span translate="no">{formatPersonName(row, "sorted")}</span></th>
                      <td {...cardCell("Church")} translate="no">{row.churchName}</td>
                      <td {...cardCell("Role")}>{submittableTypeLabels[row.delegateType]}</td>
                      <td {...cardCell("Result")}>{row.status === "DECLINED" ? submissionStatusLabels.DECLINED : (row.resolution ? resolutionWords[row.resolution] : submissionStatusLabels.ACCEPTED)}</td>
                      <td {...cardCell("Settled")}>{time(row.reviewedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        <p className={styles.note}>The most recent 100 are shown, newest first.</p>
      </section>
    </section>
  );
}
