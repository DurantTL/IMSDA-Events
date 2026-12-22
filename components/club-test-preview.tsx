"use client";

import { useEffect, useRef, useState } from "react";
import { ClubRegistrationWorkspace } from "@/components/club-registration-workspace";
import type { RegistrationHonorsCatalog } from "@/modules/honors/enrollment-repository";
import type { ComponentProps } from "react";

type Workspace = ComponentProps<typeof ClubRegistrationWorkspace>["workspace"];

/** The director's registration screen over made-up data (see `modules/club-registrations/test-preview.ts`). */
export function ClubTestPreview({ contactPrefill, honorsCatalog, workspace }: {
  contactPrefill: Record<string, string>;
  honorsCatalog: RegistrationHonorsCatalog | null;
  workspace: Workspace;
}) {
  const [run, setRun] = useState(0);
  const [finished, setFinished] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // The form is gone once the test ends, so focus moves to what replaced it.
  useEffect(() => { if (finished) heading.current?.focus(); }, [finished]);
  if (finished) {
    return (
      <section className="public-manage-card" role="status">
        <h2 ref={heading} tabIndex={-1}>Test finished</h2>
        <p>Every check on this screen passed. Nothing was registered, saved, emailed or billed.</p>
        <p className="field-help">To publish a form for the first time you still need &ldquo;Run test submission&rdquo; in the form builder.</p>
        <button className="secondary-button" onClick={() => { setRun((value) => value + 1); setFinished(false); }} type="button">Start the test again</button>
      </section>
    );
  }
  return (
    <ClubRegistrationWorkspace
      contactPrefill={contactPrefill}
      honorsCatalog={honorsCatalog}
      key={run}
      onPreviewSubmit={() => { setFinished(true); window.scrollTo({ top: 0 }); }}
      organizationId="club-test-preview"
      workspace={workspace}
    />
  );
}
