import "server-only";

import { after } from "next/server";
import webpush from "web-push";
import { getServerEnv } from "@/lib/env";
import { logError, logWarn } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { isAttendeeSessionIdle } from "@/modules/attendee-accounts/session-store";
import { accountNeedsSignInStep } from "@/modules/attendee-accounts/sign-in-gate";
import { hasAcceptedAgreement } from "@/modules/club-chat/agreement";
import type { ChatNotifyLevel, PushAction } from "@/modules/club-chat/domain";
import { clubChatEligibility } from "@/modules/club-chat/eligibility";
import { chatNotFound, ClubChatError } from "@/modules/club-chat/errors";
import { isAllowedPushEndpoint } from "@/modules/club-chat/push-endpoints";
import { clubChatPushKeys, isClubChatPushEnabled } from "@/modules/club-chat/push-settings";
import { isTeenAccountId } from "@/modules/club-chat/teens";

/**
 * Web push alerts for club groups. An alert carries only the group's id: no words, names or anything about a person.
 * Who gets one is judged again for every message, with the same checks as reading the group.
 */

export const PUSH_DEVICES_PER_ACCOUNT = 10;
export const PUSH_QUIET_MS = 5 * 60 * 1000;
const SEND_TIMEOUT_MS = 5000;

/** Saving, checking and forgetting one browser's subscription for the signed-in session. */
export async function performPushAction(accountId: string, sessionId: string, input: PushAction): Promise<{ on: boolean }> {
  const prisma = getPrisma();
  if (!(await isClubChatPushEnabled())) throw chatNotFound();

  if (input.action === "UNSUBSCRIBE") {
    await prisma.clubChatPushSubscription.deleteMany({ where: { endpoint: input.endpoint, accountId } });
    return { on: false };
  }

  if (input.action === "CHECK") {
    // A browser another account set up stops getting that account's alerts once someone else is using it.
    await prisma.clubChatPushSubscription.deleteMany({ where: { endpoint: input.endpoint, accountId: { not: accountId } } });
    // Carries the device over to a later sign-in, unless the earlier one was signed out.
    const kept = await prisma.clubChatPushSubscription.updateMany({
      where: { endpoint: input.endpoint, accountId, session: { revokedAt: null } },
      data: { sessionId },
    });
    return { on: kept.count > 0 };
  }

  if (!isAllowedPushEndpoint(input.endpoint)) {
    throw new ClubChatError("CONFLICT", "This browser's notification service is not supported.");
  }
  const data = { accountId, sessionId, p256dh: input.p256dh, auth: input.auth };
  await prisma.clubChatPushSubscription.upsert({ where: { endpoint: input.endpoint }, update: data, create: { ...data, endpoint: input.endpoint } });
  const extra = await prisma.clubChatPushSubscription.findMany({
    where: { accountId, endpoint: { not: input.endpoint } },
    orderBy: { createdAt: "desc" },
    skip: PUSH_DEVICES_PER_ACCOUNT - 1,
    select: { id: true },
  });
  if (extra.length > 0) await prisma.clubChatPushSubscription.deleteMany({ where: { id: { in: extra.map((row) => row.id) } } });
  return { on: true };
}

/** Forgets the account's devices once it is in no group at all. */
export async function removeUnusedPushSubscriptions(accountId: string) {
  const prisma = getPrisma();
  if (await prisma.clubChatMembership.count({ where: { accountId, removedAt: null, leftAt: null } }) === 0) {
    await prisma.clubChatPushSubscription.deleteMany({ where: { accountId } });
  }
}

type NewMessage = { groupId: string; authorAccountId: string; fromAdmin: boolean; minorsNoticed: boolean };

/** Sends after the response, so posting a message never waits on a push service or fails because of one. */
export function queueClubChatAlerts(message: NewMessage) {
  const work = () => sendClubChatAlerts(message);
  try {
    after(work);
  } catch {
    // Outside a request (a test or a script) there is nothing to defer past.
    void work();
  }
}

/** The account's devices whose sign-in is still good. Signed-out ones are forgotten. */
async function liveDevices(accountId: string, now: Date) {
  const prisma = getPrisma();
  const devices = await prisma.clubChatPushSubscription.findMany({
    where: { accountId },
    select: { id: true, sessionId: true, endpoint: true, p256dh: true, auth: true, session: { select: { revokedAt: true, expiresAt: true, lastSeenAt: true } } },
  });
  const signedOut = devices.filter((device) => device.session.revokedAt).map((device) => device.id);
  if (signedOut.length > 0) await prisma.clubChatPushSubscription.deleteMany({ where: { id: { in: signedOut } } });
  const live = [];
  for (const device of devices) {
    const { revokedAt, expiresAt, lastSeenAt } = device.session;
    if (revokedAt || expiresAt <= now || isAttendeeSessionIdle(lastSeenAt, now)) continue;
    if ((await accountNeedsSignInStep(accountId, device.sessionId, now)) === "OK") live.push(device);
  }
  return live;
}

type Device = Awaited<ReturnType<typeof liveDevices>>[number];
type Keys = NonNullable<Awaited<ReturnType<typeof clubChatPushKeys>>>;

/** The contact push services are given. They want an https or mailto address; a local one is refused by some. */
function vapidSubject() {
  const base = getServerEnv().APP_BASE_URL;
  return base.startsWith("https://") && !base.startsWith("https://localhost") ? base : "https://example.invalid";
}

async function push(device: Device, groupId: string, keys: Keys, fetchImpl: typeof fetch) {
  if (!isAllowedPushEndpoint(device.endpoint)) return;
  try {
    const request = webpush.generateRequestDetails(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      JSON.stringify({ groupId }),
      // No Topic header: it travels in the clear, so it would tell the push service which group this is.
      { vapidDetails: { subject: vapidSubject(), ...keys }, TTL: 3600 },
    );
    const headers = Object.fromEntries(Object.entries(request.headers)
      .filter(([name]) => name.toLowerCase() !== "content-length")
      .map(([name, value]) => [name, String(value)]));
    const response = await fetchImpl(request.endpoint, {
      method: request.method,
      headers,
      body: request.body ? new Uint8Array(request.body) : undefined,
      // A redirect is never followed: the address was checked, and only that address is posted to.
      redirect: "manual",
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (response.status === 404 || response.status === 410) {
      await getPrisma().clubChatPushSubscription.deleteMany({ where: { id: device.id } });
    } else if (!response.ok) {
      logWarn("A club group notification was not accepted.", { status: response.status });
    }
  } catch (error) {
    // The address identifies a device, so only the error's kind is logged.
    logWarn("A club group notification could not be sent.", { error: error instanceof Error ? error.name : typeof error });
  }
}

/** Never throws. One member's failure does not stop the others. */
export async function sendClubChatAlerts(message: NewMessage, options: { now?: Date; fetchImpl?: typeof fetch } = {}) {
  try {
    if (!(await isClubChatPushEnabled())) return;
    const now = options.now ?? new Date();
    const prisma = getPrisma();
    const levels: ChatNotifyLevel[] = message.fromAdmin ? ["ALL", "ANNOUNCEMENTS"] : ["ALL"];
    const due = {
      removedAt: null,
      leftAt: null,
      mutedAt: null,
      notify: { in: levels },
      OR: [{ lastAlertAt: null }, { lastAlertAt: { lte: new Date(now.getTime() - PUSH_QUIET_MS) } }],
    };
    const members = await prisma.clubChatMembership.findMany({
      where: { ...due, groupId: message.groupId, accountId: { not: message.authorAccountId }, account: { clubChatPushSubscriptions: { some: {} } } },
      select: { id: true, accountId: true, personId: true, accountEmail: true, group: { select: { ministry: true, teensAllowed: true } } },
    });
    if (members.length === 0) return;
    const keys = await clubChatPushKeys();
    if (!keys) return;
    // One at a time: each eligibility check is several reads.
    for (const member of members) {
      try {
        const eligibility = await clubChatEligibility(member.accountId, { personId: member.personId, accountEmail: member.accountEmail, ministry: member.group.ministry, teensAllowed: member.group.teensAllowed }, now);
        if (!eligibility.eligible) {
          // These accounts may never use club groups as they stand; other reasons can pass, so the devices are kept.
          if (["UNVERIFIED", "YOUTH_ACCOUNT", "UNDER_18", "PARENT_PERMISSION", "TEEN_AGE"].includes(eligibility.reason)) {
            await prisma.clubChatPushSubscription.deleteMany({ where: { accountId: member.accountId } });
          }
          continue;
        }
        if (!(await hasAcceptedAgreement(member.accountId))) continue;
        // No alert for a message someone under 18 cannot read.
        if (!message.minorsNoticed && await isTeenAccountId(member.accountId, now)) continue;
        const devices = await liveDevices(member.accountId, now);
        if (devices.length === 0) continue;
        // Claimed in one write, so two messages at once still make one alert.
        const claimed = await prisma.clubChatMembership.updateMany({ where: { ...due, id: member.id }, data: { lastAlertAt: now } });
        if (claimed.count === 0) continue;
        await Promise.all(devices.map((device) => push(device, message.groupId, keys, options.fetchImpl ?? fetch)));
      } catch (error) {
        logError("A club group notification check failed", error);
      }
    }
  } catch (error) {
    logError("Sending club group notifications failed", error);
  }
}

/** What the Groups page shows for notifications: each listed group's choice. */
export async function listPushChoices(accountId: string, groups: { id: string; name: string; muted: boolean }[]) {
  const rows = await getPrisma().clubChatMembership.findMany({
    where: { accountId, groupId: { in: groups.map((group) => group.id) } },
    select: { groupId: true, notify: true },
  });
  const levels = new Map(rows.map((row) => [row.groupId, row.notify]));
  return groups.map(({ id, name, muted }) => ({ id, name, muted, notify: levels.get(id) ?? ("ANNOUNCEMENTS" as const) }));
}
