/**
 * Whether one registration form can be deleted. Only a form nothing was ever built on may go: a form with registrations,
 * signed records or saved drafts stays, withdrawn if it should not be offered.
 */
export type FormUsage = {
  isPublished: boolean;
  registrations: number;
  signedRecords: number;
  staffDrafts: number;
  /** Club directors' unsubmitted registrations that would have no published form left to open. */
  strandedClubDrafts: number;
  parentSignUps: number;
  uploadedFiles: number;
  assignmentRuns: number;
};

const count = (value: number, singular: string, plural = `${singular}s`) => `${value} ${value === 1 ? singular : plural}`;

/** The plain reason a form cannot be deleted, or null when it can. */
export function formDeletionBlocker(usage: FormUsage): string | null {
  if (usage.isPublished) return "This form is published. Withdraw it first, then delete it.";
  const held = [
    usage.registrations > 0 && count(usage.registrations, "registration"),
    usage.signedRecords > 0 && count(usage.signedRecords, "signed record"),
    usage.staffDrafts > 0 && count(usage.staffDrafts, "registration started by staff", "registrations started by staff"),
    usage.strandedClubDrafts > 0 && count(usage.strandedClubDrafts, "saved club draft"),
    usage.parentSignUps > 0 && count(usage.parentSignUps, "parent sign-up"),
    usage.uploadedFiles > 0 && count(usage.uploadedFiles, "uploaded file"),
    usage.assignmentRuns > 0 && count(usage.assignmentRuns, "class or group assignment run"),
  ].filter((part): part is string => Boolean(part));
  if (held.length === 0) return null;
  return `This form can't be deleted because it has ${held.join(", ")}. It can stay withdrawn, where the public never sees it.`;
}
