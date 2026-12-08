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
