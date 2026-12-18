import "server-only";

import { AccessDeniedError } from "@/modules/access/authorization";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";
import type { DraftTester } from "@/modules/content-blocks/draft-test-send";
import { areaCoordinatorDraftScope, type DraftAuthor, type DraftScope } from "@/modules/content-blocks/drafts";
import { currentAreaCoordinatorViewer, type AreaCoordinatorViewer } from "@/modules/organizations/area-coordinators";

/**
 * Who may keep and send block email drafts as an Area Coordinator (#2248): a real Area Coordinator, on their own attendee
 * account, who has passed the second sign-in step (the same check as every coordinator page, `currentAreaCoordinatorViewer`).
 * The viewer, the author, the test address and the draft scope all come from here, from the sign-in, never from a request,
 * and the account id inside each is the viewer's own, so none of them can disagree.
 *
 * - Signed out, an account with no coordinator grant, a grant without the second step: "not found", the answer every
 *   coordinator route gives, so a route does not say whether it exists.
 * - Staff acting as an Area Coordinator (#442): refused. A draft belongs to an attendee account and an act-as session has
 *   none; staff already write and send from the staff message builder. (The page says so and links there.)
 */
export type AreaDraftAccess = {
  viewer: Extract<AreaCoordinatorViewer, { kind: "ATTENDEE" }>;
  /** The staff-scope drafts this coordinator created, and only those. */
  scope: DraftScope & { organizationId: null; createdByAccountId: string };
  author: DraftAuthor & { accountId: string };
  tester: DraftTester;
};

const NOT_FOUND = () => new MessageDraftError("NOT_FOUND", "That page could not be found.");

/** The access, or null for an acting staff member (`"ACTING"`) or someone who is not a coordinator (`null`). */
export async function resolveAreaDraftAccess(): Promise<AreaDraftAccess | "ACTING" | null> {
  const viewer = await currentAreaCoordinatorViewer();
  if (!viewer) return null;
  if (viewer.kind !== "ATTENDEE") return "ACTING";
  const { account } = await getCurrentAttendee();
  if (!account || account.id !== viewer.accountId) return null;
  return {
    viewer,
    scope: areaCoordinatorDraftScope(account.id),
    author: { accountId: account.id },
    tester: { kind: "account", id: account.id, email: account.verifiedEmail, displayName: account.displayName },
  };
}

export async function requireAreaDraftAccess(): Promise<AreaDraftAccess> {
  const access = await resolveAreaDraftAccess();
  if (access === "ACTING") {
    throw new AccessDeniedError("Staff acting as an Area Coordinator can't keep or send these emails. Use the staff message builder.", 403, "PERMISSION_DENIED");
  }
  if (!access) throw NOT_FOUND();
  return access;
}
