import type { Metadata } from "next";
import Link from "next/link";
import { AccessRestricted } from "@/components/access-restricted";
import { ClubTestPreview } from "@/components/club-test-preview";
import { getClubTestPreview, SAMPLE_CLUB_NAME } from "@/modules/club-registrations/test-preview";
import { resolveEventContext } from "@/modules/events/selection";
import { singleSearchParam } from "@/modules/club-teams/domain";
import styles from "./club-test.module.css";

export const metadata: Metadata = { title: "Test as a club" };
export const dynamic = "force-dynamic";

/** A staff test of one form version as a club director sees it, over a made-up club. Saves and sends nothing. */
export default async function ClubTestPage({ searchParams }: { searchParams: Promise<{ event?: string; form?: string | string[]; version?: string | string[] }> }) {
  const { event: requested, form: rawForm, version: rawVersion } = await searchParams;
  const form = singleSearchParam(rawForm);
  const version = singleSearchParam(rawVersion);
  const { event, permissions } = await resolveEventContext(requested);
  if (!permissions.includes("MANAGE_FORMS")) {
    return <AccessRestricted title="Registration form access is restricted" detail="Event administrators and registration managers can test event forms." whoToAsk="your event administrator" />;
  }
  const preview = form && version ? await getClubTestPreview(event.id, form, version) : null;
  const builderHref = `/registration-builder?event=${encodeURIComponent(event.id)}`;
  return (
    <div className={styles.page}>
      <div className="inline-notice warning" role="status">
        <strong>Test only.</strong> This is what a club director sees, using a made-up club ({SAMPLE_CLUB_NAME}) and a made-up roster. Nothing is saved, sent or billed.
      </div>
      <p><Link className="secondary-button" href={builderHref}>Back to the form builder</Link></p>
      {!preview ? (
        <p className="inline-notice">There is nothing to show. A club test needs a saved form version on a club event that is billed to churches.</p>
      ) : (
        <>
          <h2 className={styles.eventName}>{event.name}</h2>
          <p className="field-help">Form: <strong>{preview.formName}</strong></p>
          {preview.notices.map((notice) => <p className="inline-notice warning" key={notice}>{notice}</p>)}
          <p className="field-help">
            The test is always open. It does not fill in a director&apos;s own name, email or phone, show Sterling Volunteers notices, check promo codes, or check team size, class seats and per-club limits.
          </p>
          {preview.otherForm && (
            <p className="inline-notice warning">
              Clubs are currently shown a different form on this event, <strong>{preview.otherForm.name}</strong>.{" "}
              {preview.otherForm.replacedOnPublish ? "Publishing this one would replace it, because clubs get the oldest published form." : "Publishing this one will not change what clubs see, because clubs get the oldest published form."}
            </p>
          )}
          {preview.problem
            ? <p className="inline-notice error" role="alert">{preview.problem} Clubs could not register with this form as it is.</p>
            : <ClubTestPreview contactPrefill={preview.contactPrefill} honorsCatalog={preview.honorsCatalog} workspace={preview.workspace} />}
        </>
      )}
    </div>
  );
}
