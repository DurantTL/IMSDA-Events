/** Whether a club's Forms tab has nothing at all yet, so it shows one "Getting started" box instead of separate empty boxes. */
export function clubFormsNothingYet(input: {
  templateCount: number;
  slipEnabled: boolean;
  outingCount: number;
  madeFormCount: number;
  /** Made forms were refused for this viewer (a staff member acting as the director): the page can't know they are empty. */
  madeFormsRefused: boolean;
  submissionCount: number;
  linkCount: number;
}): boolean {
  return input.templateCount === 0 && !input.slipEnabled && input.outingCount === 0 && input.madeFormCount === 0
    && !input.madeFormsRefused && input.submissionCount === 0 && input.linkCount === 0;
}
