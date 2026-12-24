/**
 * Proves the Union Admin role (#2365) against a real PostgreSQL database.
 *
 * - Off: on a copy that is not a union's, a grant row does nothing.
 * - On: Event Admin on every event but the billing container, with no health information and no invoice finalizing;
 *   Clubs Administrator work without the club role hand-out; no health permission from any virtual membership.
 * - Acting as a director: the act-as is marked as a Union Admin's and its audit rows name the role, with no request
 *   context to remember it.
 * - Club form answers: on a union's copy, and after a grant has been removed, an Event Admin assignment alone opens no
 *   sensitive answers, for a second staff login too.
 * - Revoke: the access and the marks are gone on the next lookup.
 * Uses fictitious rows it creates and removes itself, and restores the union setting it found.
 *
 *   npm run test:union-admin
 */
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";

loadEnvConfig(process.cwd());
process.env.SECRET_ENCRYPTION_KEY ||= "verify-union-admin-synthetic-key-not-a-secret";

const databaseHost = (() => {
  try { return new URL(process.env.DATABASE_URL ?? "").hostname; } catch { return ""; }
})();
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(databaseHost)) {
  console.error(`Refusing to run: DATABASE_URL points at "${databaseHost || "nothing"}", not a local or CI database.`);
  process.exit(1);
}

const prisma = new PrismaClient();
const P = "uadm";
const id = (name: string) => `${P}_${name}`;
const unionId = id("union");
const sysAdminId = id("sysadmin");
const generalEventId = id("general");
const billingEventId = id("billing");
const clubId = id("orgclub");
const secondId = id("second");
const sessionId = id("session");

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function cleanup() {
  await prisma.auditLog.deleteMany({ where: { actorUserId: { startsWith: `${P}_` } } });
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('imsda.event_deletion', 'on', true)`;
    await tx.event.deleteMany({ where: { id: { startsWith: `${P}_` } } });
  });
  await prisma.unionAdministratorGrant.deleteMany({ where: { userId: { startsWith: `${P}_` } } });
  await prisma.organization.deleteMany({ where: { id: clubId } });
  await prisma.user.deleteMany({ where: { id: { startsWith: `${P}_` } } });
}

const eventBase = { startsAt: new Date("2028-10-13T15:00:00Z"), endsAt: new Date("2028-10-15T18:00:00Z"), timezone: "America/Chicago" };

async function main() {
  const { requirePermission } = await import("../modules/access/authorization");
  const { hasActiveClubsAdministratorGrant } = await import("../modules/access/club-event-access");
  const { requireMayApproveForEmails, requireMayHandOutClubRoles } = await import("../modules/access/union-role-limits");
  const { setUnionCopyEnabled } = await import("../modules/access/union-copy-switch");
  const { findActiveMembership } = await import("../modules/events/repository");
  const { eventAdminOpensClubFormAnswers } = await import("../modules/access/union-copy");
  const { staffClubFormsAccess } = await import("../modules/club-forms/access");
  const { actAsActor } = await import("../modules/organizations/access");
  const { actAsClubDirector, resolveActiveActAs } = await import("../modules/organizations/staff-act-as");

  await cleanup();
  const settingBefore = (await prisma.platformSettings.findUnique({ where: { id: "platform" }, select: { unionCopyEnabled: true } }))?.unionCopyEnabled === true;
  try {
    await prisma.user.createMany({
      data: [
        { id: unionId, email: `${P}-union@example.test`, displayName: "Union Check Staff" },
        { id: secondId, email: `${P}-second@example.test`, displayName: "Union Check Second Login" },
        { id: sysAdminId, email: `${P}-sysadmin@example.test`, displayName: "Union Check System Admin", globalRole: "SYSTEM_ADMIN" },
      ],
    });
    await prisma.authCredential.create({ data: { userId: unionId, passwordHash: "synthetic-not-a-password-hash" } });
    await prisma.organization.create({ data: { id: clubId, name: "Uadm Check Club", normalizedName: "uadm check club", type: "CLUB" } });
    await prisma.event.create({ data: { id: generalEventId, slug: `${P}-general`, name: "Uadm Camp Meeting", audience: "GENERAL", ...eventBase } });
    await prisma.event.create({ data: { id: billingEventId, slug: `${P}-billing`, name: "Uadm Billing", audience: "GENERAL", isBillingContainer: true, ...eventBase } });
    await prisma.unionAdministratorGrant.create({ data: { userId: unionId, grantedByUserId: sysAdminId } });

    const session = { user: { id: unionId, email: `${P}-union@example.test`, displayName: "Union Check Staff", globalRole: null } };
    const allowed = async (eventId: string, permission: Parameters<typeof requirePermission>[2]) => {
      try { await requirePermission(session, eventId, permission, findActiveMembership); return true; } catch { return false; }
    };
    const refused = async (run: () => Promise<unknown>) => {
      try { await run(); return false; } catch { return true; }
    };

    // ---- Off ----
    await setUnionCopyEnabled(false, sysAdminId);
    assert((await findActiveMembership(unionId, generalEventId)) === null, "off: a grant row gives no event access");
    assert(!(await hasActiveClubsAdministratorGrant(unionId)), "off: a grant row is not a Clubs Administrator");

    // ---- On ----
    await setUnionCopyEnabled(true, sysAdminId);
    assert(await allowed(generalEventId, "MANAGE_STAFF"), "on: Event Admin on a general event");
    assert(!(await allowed(billingEventId, "VIEW_EVENT")), "on: the billing container stays closed");
    assert(!(await allowed(generalEventId, "VIEW_HEALTH_INFORMATION")), "on: no health information");
    assert(!(await allowed(generalEventId, "FINALIZE_INVOICES")), "on: no invoice finalizing");
    assert((await prisma.eventMembership.count({ where: { userId: unionId, permissions: { has: "VIEW_HEALTH_INFORMATION" } } })) === 0, "on: no health permission is stored");
    assert(await hasActiveClubsAdministratorGrant(unionId), "on: works as a Clubs Administrator");
    assert(await refused(() => requireMayHandOutClubRoles(unionId)), "on: club roles can't be handed out");
    assert(await refused(() => requireMayApproveForEmails(unionId, [`${P}-union@example.test`])), "on: an own request can't be approved");
    await requireMayApproveForEmails(unionId, [`${P}-someone@example.test`]);
    await requireMayHandOutClubRoles(sysAdminId);

    // ---- Club form answers ----
    await prisma.eventMembership.createMany({ data: [unionId, secondId].map((userId) => ({ eventId: generalEventId, userId, role: "EVENT_ADMIN" as const })) });
    const formAnswers = async (userId: string) => {
      const memberships = await prisma.eventMembership.findMany({ where: { userId, status: "ACTIVE", role: "EVENT_ADMIN" }, select: { role: true, event: { select: { timezone: true, endsAt: true } } } });
      return staffClubFormsAccess({ globalRole: null }, memberships, new Date("2028-10-01T00:00:00Z"), false, false, await eventAdminOpensClubFormAnswers(userId)).sensitiveAnswers;
    };
    assert(!(await formAnswers(secondId)), "on: a second staff login added as Event Admin reads no sensitive answers");
    await setUnionCopyEnabled(false, sysAdminId);
    assert(await formAnswers(secondId), "off: an Event Admin with no grant row reads them as before");
    await prisma.unionAdministratorGrant.update({ where: { userId: unionId }, data: { revokedAt: new Date() } });
    assert(!(await formAnswers(unionId)), "off: a removed grant with a leftover Event Admin row reads none");
    await setUnionCopyEnabled(true, sysAdminId);
    assert(!(await formAnswers(unionId)), "on: a removed grant with a leftover Event Admin row reads none");
    await prisma.unionAdministratorGrant.update({ where: { userId: unionId }, data: { revokedAt: null } });
    await prisma.eventMembership.deleteMany({ where: { userId: { in: [unionId, secondId] } } });

    // ---- Acting as a director, outside any request context ----
    const now = new Date();
    await prisma.userSession.create({ data: { id: sessionId, userId: unionId, tokenHash: id("token"), expiresAt: new Date(now.getTime() + 3_600_000), lastSeenAt: now } });
    const actor = await actAsActor(session.user);
    assert(actor.viaUnionAdministrator === true, "the actor is marked as a Union Admin's");
    await actAsClubDirector(actor, sessionId, clubId, now);
    assert((await resolveActiveActAs(sessionId, now))?.viaUnionAdministrator === true, "the act-as carries the mark");
    const row = await prisma.auditLog.findFirstOrThrow({ where: { actorUserId: unionId, action: "ACT_AS_CLUB_DIRECTOR" } });
    assert((row.metadata as { actorRole?: string } | null)?.actorRole === "UNION_ADMINISTRATOR", "the audit row names the Union Admin role");
    assert(row.summary.startsWith("A Union Admin "), "the audit summary names the Union Admin role");

    // ---- Revoke ----
    await prisma.unionAdministratorGrant.update({ where: { userId: unionId }, data: { revokedAt: new Date() } });
    assert((await findActiveMembership(unionId, generalEventId)) === null, "revoke: no event access on the next lookup");
    assert(!(await hasActiveClubsAdministratorGrant(unionId)), "revoke: no longer a Clubs Administrator");
    assert((await resolveActiveActAs(sessionId, now)) === null, "revoke: the act-as no longer counts");

    console.log("Union Admin: all checks passed.");
  } finally {
    await setUnionCopyEnabled(settingBefore, sysAdminId).catch(() => undefined);
    await cleanup().catch(() => undefined);
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => { await prisma.$disconnect(); });
