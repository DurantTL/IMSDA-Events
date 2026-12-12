/** Constants and types the delegate screens share with the server rules. No imports, so client components can use it. (#2047) */

export const DELEGATE_TYPES = ["REGULAR", "AT_LARGE", "ALTERNATE", "OBSERVER"] as const;
export type DelegateType = (typeof DELEGATE_TYPES)[number];

export const delegateTypeLabels: Record<DelegateType, string> = {
  REGULAR: "Regular delegate",
  AT_LARGE: "Delegate at large",
  ALTERNATE: "Alternate",
  OBSERVER: "Observer",
};

export const MAX_IMPORT_ROWS = 1_500;
export const MAX_IMPORT_CHARACTERS = 600_000;
export const NAME_MAX = 80;
export const CHURCH_MAX = 160;
export const AREA_MAX = 80;
export const EMAIL_MAX = 254;

export type ImportStatus = "NEW" | "UPDATED" | "UNCHANGED" | "PROBLEM";
export const IMPORT_STATUSES: readonly ImportStatus[] = ["NEW", "UPDATED", "UNCHANGED", "PROBLEM"];

export type PreviewRow = {
  line: number;
  status: ImportStatus;
  name: string;
  church: string;
  type: string;
  reasons: string[];
};

// Check-in and quorum (slice 2). Client-safe: the check-in form and the settings form read these.
export const ATTENDANCE_MODES = ["IN_PERSON", "VIRTUAL"] as const;
export type AttendanceMode = (typeof ATTENDANCE_MODES)[number];
export const attendanceModeLabels: Record<AttendanceMode, string> = {
  IN_PERSON: "Present in person",
  VIRTUAL: "Present virtually",
};

export const CLICKER_MIN = 1;
export const CLICKER_MAX = 9999;
export const DEFAULT_QUORUM_PERCENT = 51;
export const QUORUM_PERCENT_MIN = 1;
export const QUORUM_PERCENT_MAX = 100;
/** The leftover-members rule for the allotment: a remainder of at least this many (of 25) adds one delegate. Blank until the conference sets it. */
export const MAJOR_FRACTION_MIN = 1;
export const MAJOR_FRACTION_MAX = 24;
/** The word typed to confirm the dry-run reset. */
export const RESET_CONFIRMATION = "RESET";

// QR badges (slice 3). Client-safe: the check-in station's scanner reads these.
/** The start of a delegate badge's QR text. A person's attendee pass and a club pass start differently, so none is mistaken for another. */
export const DELEGATE_BADGE_PREFIX = "delegate-badge.v1";
export const BADGE_TOKEN_MAX_LENGTH = 400;

/** The badge token in a scanned code or typed text, or null. A delegate badge is the token itself. */
export function extractDelegateBadgeToken(value: string): string | null {
  const candidate = value.trim();
  return candidate.length <= BADGE_TOKEN_MAX_LENGTH && candidate.startsWith(`${DELEGATE_BADGE_PREFIX}.`) ? candidate : null;
}
