import "server-only";

import { helperHasSharedForms } from "@/modules/club-made-forms/help-access";

/**
 * Whether a menu should show "Shared with you" (#2099): only when the person has a live grant. Chrome only: the pages and
 * routes check the grant again on every request, so this never grants anything.
 */
export const coordinatorHasSharedForms = (accountId: string) => helperHasSharedForms({ kind: "AREA_COORDINATOR", accountId });
export const staffHasSharedForms = (userId: string) => helperHasSharedForms({ kind: "STAFF", userId });
