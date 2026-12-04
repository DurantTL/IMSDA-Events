"use client";

import { useBranding } from "@/components/branding-provider";
import { ErrorBoundaryView, supportOfficeName } from "@/components/error-boundary-view";

export default function SegmentError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const branding = useBranding();
  return <ErrorBoundaryView error={error} retry={retry} variant="public" supportEmail={branding.generalHelpEmail} supportOffice={supportOfficeName(branding.shortName, "general")} />;
}
