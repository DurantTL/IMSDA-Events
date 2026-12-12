/** Constants and labels the church submission screens share with the server rules. No imports, so client components can use them. (#2047, slice 4) */

/** The delegate types a church can name. At-large delegates and observers come only from the secretary's list. */
export const SUBMITTABLE_TYPES = ["REGULAR", "ALTERNATE"] as const;
export type SubmittableType = (typeof SUBMITTABLE_TYPES)[number];

export const submittableTypeLabels: Record<SubmittableType, string> = {
  REGULAR: "Regular delegate",
  ALTERNATE: "Alternate",
};

export const MEMBER_COUNT_MAX = 100_000;
/** How long a church's private link works. The secretary's office can replace it or turn it off at any time. */
export const LINK_DAYS = 60;
/** Names a church can have waiting at once: far above any allotment, so a link cannot be used to fill the table. */
export const MAX_SUBMISSIONS_PER_CHURCH = 80;

export type SubmissionStatus = "SUBMITTED" | "ACCEPTED" | "DECLINED";

/** What the church and the secretary's office read for each state. */
export const submissionStatusLabels: Record<SubmissionStatus, string> = {
  SUBMITTED: "Submitted by church",
  ACCEPTED: "Accepted",
  DECLINED: "Not accepted",
};

export const REVIEW_DECISIONS = ["ADD_NEW", "KEEP_LIST_ROW", "UPDATE_LIST_ROW", "DECLINE"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];
