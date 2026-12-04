"use client";

import { OwnHeaderState } from "@/components/own-header-state";
import { useBranding } from "@/components/branding-provider";
import { ErrorBoundaryView, supportOfficeName } from "@/components/error-boundary-view";

export default function SegmentError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const branding = useBranding();
  return (
    <>
      <OwnHeaderState />
      <ErrorBoundaryView error={error} retry={retry} variant="workspace" supportEmail={branding.clubHelpEmail} supportOffice={supportOfficeName(branding.shortName, "youth")} />
    </>
  );
}
