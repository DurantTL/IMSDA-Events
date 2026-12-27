"use client";

import { useEffect } from "react";
import { useBranding } from "@/components/branding-provider";
import { ErrorBoundaryView, supportOfficeName } from "@/components/error-boundary-view";
import { sendPageUse } from "@/components/page-use-beacon";

/** The signed-in event pages sit under the public error screen, which sends nothing, so they count their own failures. */
export default function SegmentError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const branding = useBranding();
  useEffect(() => { sendPageUse({ error: true }); }, [error]);
  return <ErrorBoundaryView error={error} retry={retry} variant="public" supportEmail={branding.generalHelpEmail} supportOffice={supportOfficeName(branding.shortName, "general")} />;
}
