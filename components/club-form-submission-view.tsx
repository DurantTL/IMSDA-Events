import { ClubFormFileList } from "@/components/club-form-file-list";
import { ExactValue } from "@/components/exact-value";
import { LockKeyhole } from "lucide-react";
import { formatClubFormAnswer, RESTRICTED_LABEL } from "@/modules/club-forms/domain";
import type { ClubFormSubmissionView as SubmissionView } from "@/modules/club-forms/submissions";
import { fieldDisplayLabel, isFieldVisible } from "@/modules/forms/definition";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";

const LOCKED_LABEL = "Locked";
const LOCKED_NOTE = "Locked: the personal-data key is unavailable right now. Sensitive answers show again when it loads.";

const statusLabel = { DRAFT: "Draft", SUBMITTED: "Submitted" } as const;

function submittedOn(value: string | null) {
  if (!value) return "Not submitted";
  return formatInConferenceTime(value, { month: "long", day: "numeric", year: "numeric" });
}

/**
 * One filled-in club form, laid out to print cleanly on a page for the club's
 * paper files (#610). A sensitive answer the viewer may not read shows
 * "Restricted" whether or not it was answered, so a blank tells nothing.
 * Nothing here decides access: the submission it is given was already
 * filtered by `getSubmissionForViewer`.
 */
export function ClubFormSubmissionView({ submission, fileBase }: { submission: Omit<SubmissionView, "files" | "filesRestricted"> & Partial<Pick<SubmissionView, "files" | "filesRestricted">>; fileBase?: string }) {
  const restricted = new Set(submission.restrictedKeys);
  const locked = new Set(submission.lockedKeys);
  const { definition, sectionNotes } = submission.template;
  const hidden = new Set(submission.template.hiddenFieldKeys ?? []);
  // A field hidden from new forms (#712) shows only when it holds an answer (or may hold one this viewer cannot read).
  // Files (#2361): the server sends names only to the club's director or deputy and system administrators.
  const files = submission.files ?? [];
  const filesFor = (key: string) => files.filter((file) => file.fieldKey === key);
  const fileKeys = new Set(definition.sections.flatMap((section) => section.fields).filter((field) => field.type === "FILE").map((field) => field.key));
  const otherFiles = files.filter((file) => !fileKeys.has(file.fieldKey));
  const holdsNothing = (key: string) => hidden.has(key)
    && (fileKeys.has(key) ? filesFor(key).length === 0 : restricted.has(key) ? !submission.hasSensitiveAnswers : submission.answers[key] === undefined);

  return (
    <article className="club-form-sheet">
      <header className="club-form-sheet-header">
        <p className="public-registration-eyebrow">{`${submission.organization.name} · Club year ${submission.clubYear}`}</p>
        <h2 lang={definition.language}>{definition.title}</h2>
        {definition.description && <p lang={definition.language}>{definition.description}</p>}
        <p className="club-form-sheet-meta">
          <span>{statusLabel[submission.status]}{submission.status === "SUBMITTED" ? ` on ${submittedOn(submission.submittedAt)}` : ""}</span>
          {submission.subjectName && <span>For <ExactValue>{submission.subjectName}</ExactValue></span>}
          <span>{submission.enteredVia === "LINK" ? "Filled in through a private link" : "Filled in by the club"}</span>
          {submission.linkSentBy && (
            <span>
              Link sent by {submission.linkSentBy.role === "AREA_COORDINATOR" ? "an Area Coordinator" : "a club leader"}
              {submission.linkSentBy.name && <> (<span translate="no">{submission.linkSentBy.name}</span>)</>}
            </span>
          )}
        </p>
        {locked.size > 0 && (
          <p className="club-form-restricted-note">
            <LockKeyhole aria-hidden="true" size={13} /> {LOCKED_NOTE}
          </p>
        )}
        {restricted.size > 0 && (
          <p className="club-form-restricted-note">
            <LockKeyhole aria-hidden="true" size={13} /> Sensitive answers are shown as {RESTRICTED_LABEL} for your role.
          </p>
        )}
      </header>

      {submission.template.printLayout === "PASSENGER_LIST"
        ? <PassengerList locked={locked} restricted={restricted} submission={submission} />
        : definition.sections.map((section) => {
          const fields = section.fields.filter((field) => isFieldVisible(field, submission.answers) && !holdsNothing(field.key));
          if (fields.length === 0) return null;
          return (
            <section className="club-form-sheet-section" key={section.id}>
              <h3 lang={definition.language}>{section.title}</h3>
              {(sectionNotes[section.id] ?? []).map((note, index) => <p className="club-form-note" key={index} lang={definition.language}>{note}</p>)}
              <dl className="club-form-answers">
                {fields.map((field) => (
                  <div key={field.id}>
                    <dt lang={definition.language}>{fieldDisplayLabel(field)}</dt>
                    <dd translate="no">
                      {field.type === "FILE"
                        ? submission.filesRestricted
                          ? <span className="club-form-restricted">{RESTRICTED_LABEL}</span>
                          : filesFor(field.key).length > 0
                            ? <ClubFormFileList fileBase={fileBase} files={filesFor(field.key)} />
                            : <span className="club-form-blank">—</span>
                        : restricted.has(field.key)
                        ? <span className="club-form-restricted">{RESTRICTED_LABEL}</span>
                        : locked.has(field.key)
                          ? <span className="club-form-restricted">{LOCKED_LABEL}</span>
                          : field.options.length > 0 && formatClubFormAnswer(field, submission.answers[field.key])
                            ? <span lang={definition.language}>{formatClubFormAnswer(field, submission.answers[field.key])}</span>
                            : formatClubFormAnswer(field, submission.answers[field.key]) || <span className="club-form-blank">—</span>}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          );
        })}
      {otherFiles.length > 0 && (
        <section className="club-form-sheet-section">
          <h3>Other files</h3>
          <ClubFormFileList fileBase={fileBase} files={otherFiles} />
        </section>
      )}
    </article>
  );
}

const rollCalls = [1, 2, 3, 4, 5] as const;

function PassengerList({ submission, restricted, locked }: { submission: Omit<SubmissionView, "files" | "filesRestricted">; restricted: Set<string>; locked: Set<string> }) {
  const { definition, sectionNotes } = submission.template;
  const answer = (key: string) => {
    const value = submission.answers[key];
    return typeof value === "string" ? value : "";
  };
  const contacts = definition.sections[0];
  // A row counts if anything was written on it: a passenger with an emergency contact but no name stays on the sheet.
  const passengers = Array.from({ length: 20 }, (_, index) => index + 1)
    .filter((n) => answer(`passenger_${n}_name`) || answer(`passenger_${n}_phone`) || answer(`passenger_${n}_emergency_contact`));
  return (
    <>
      <section className="club-form-sheet-section">
        <h3>{contacts.title}</h3>
        {(sectionNotes[contacts.id] ?? []).map((note, index) => <p className="club-form-note" key={index}>{note}</p>)}
        <dl className="club-form-answers">
          {contacts.fields.map((field) => (
            <div key={field.id}>
              <dt>{fieldDisplayLabel(field)}</dt>
              <dd translate="no">{formatClubFormAnswer(field, submission.answers[field.key]) || <span className="club-form-blank">—</span>}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="club-form-sheet-section">
        <h3>Passengers and roll call</h3>
        <table className="club-form-roll-table">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Passenger</th>
              <th scope="col">Phone</th>
              <th scope="col">Emergency contact</th>
              {rollCalls.map((call) => <th className="club-form-roll-cell" key={call} scope="col">{call}</th>)}
            </tr>
          </thead>
          <tbody>
            {passengers.length === 0 && <tr><td colSpan={4 + rollCalls.length}>No passengers listed.</td></tr>}
            {passengers.map((n, row) => (
              <tr key={n}>
                <td>{row + 1}</td>
                <td>{answer(`passenger_${n}_name`) ? <ExactValue>{answer(`passenger_${n}_name`)}</ExactValue> : <span className="club-form-blank">(no name)</span>}</td>
                <td translate="no">{answer(`passenger_${n}_phone`)}</td>
                <td translate="no">
                  {restricted.has(`passenger_${n}_emergency_contact`)
                    ? <span className="club-form-restricted">{RESTRICTED_LABEL}</span>
                    : locked.has(`passenger_${n}_emergency_contact`)
                      ? <span className="club-form-restricted">{LOCKED_LABEL}</span>
                      : answer(`passenger_${n}_emergency_contact`)}
                </td>
                {rollCalls.map((call) => <td className="club-form-roll-cell" key={call}><span className="club-form-roll-box" /></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
