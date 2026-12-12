import "server-only";

import { getPrisma } from "@/lib/prisma";
import { assertScopedToggleAllowed, loadScopedToolEvent, requireAreaCoordinatorToggleActor, scopedModuleIsOn, writeScopedModuleSwitch, type ScopedToggleActor } from "@/modules/event-modules/scoped-toggle";
import { RECOGNITION_MODULE_KEY } from "@/modules/recognitions/domain";
import { coordinatorMinistriesForAccount } from "@/modules/organizations/area-coordinators";
import type { RecognitionActor } from "@/modules/recognitions/repository";

/**
 * Switching Recognitions on or off (#1683) is the shared scoped switch (`scoped-toggle.ts`): a system administrator, an Event Admin
 * or the Clubs Administrator (`requireStaffToggleAccess`), or an active Area Coordinator on a published club event after the second
 * sign-in step. Off hides the tool and keeps every mark.
 */
export async function applyRecognitionsSwitch(actor: ScopedToggleActor, eventId: string, enabled: boolean) {
  await assertScopedToggleAllowed(RECOGNITION_MODULE_KEY, actor);
  await loadScopedToolEvent(eventId, actor.kind, "Recognitions are for club events. Choose a club event, or this one may be archived.");
  await getPrisma().$transaction(async (tx) => {
    await writeScopedModuleSwitch(tx, { actor, eventId, moduleKey: RECOGNITION_MODULE_KEY, enabled });
  });
  return { enabled: await scopedModuleIsOn(eventId, RECOGNITION_MODULE_KEY) };
}

/**
 * The signed-in Area Coordinator as a recognitions actor: an active grant with the second sign-in step passed (a staff member acting
 * as a coordinator is refused, like every coordinator tool), carrying the ministries on the grant. Anyone else gets "not found".
 */
export async function requireAreaCoordinatorRecognitionActor(): Promise<RecognitionActor & { kind: "area-coordinator" }> {
  const actor = await requireAreaCoordinatorToggleActor();
  return { kind: "area-coordinator", accountId: actor.accountId, clubKinds: await coordinatorMinistriesForAccount(actor.accountId) };
}
