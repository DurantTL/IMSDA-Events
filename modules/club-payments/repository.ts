import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logWarn } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { createOpaqueToken, hashOpaqueToken } from "@/modules/access/tokens";
import {
  canTransition,
  CARD_PAYMENTS_FEATURE_KEY,
  clubPaymentProviderLabels,
  oauthStateMinutes,
  tokenNeedsRenewal,
  type ClubPaymentProviderKey,
  type ClubPaymentStaffAction,
  type ClubPaymentStatus,
  clubPaymentTransitions,
} from "@/modules/club-payments/domain";
import { getClubPaymentAdapter } from "@/modules/club-payments/adapters";
import { stopClubAutopays } from "@/modules/club-payments/autopay-stop";
import { closeOpenPayPalOrders } from "@/modules/club-payments/paypal-expire";
import { expireOpenStripeCheckouts } from "@/modules/club-payments/stripe-expire";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { ClubPaymentProviderError, type ClubPaymentProviderAdapter, type ProviderConnection } from "@/modules/club-payments/provider";
import { openAccessToken, openRefreshToken, sealAccessToken, sealingAvailable, sealRefreshToken } from "@/modules/club-payments/token-store";

/**
 * Club card payment connections (#2093): the record of which church account a club may take card payments into, and the
 * steps that move it (connect, approve, pause, resume, disconnect). Nothing here charges or refunds anyone.
 *
 * What leaves this file is a `ClubPaymentConnectionView`: provider, business name, status and dates. The sealed token
 * columns are read only by the disconnect and renewal code below, opened in memory for a call to the provider, and never
 * returned, logged, put in an error, or written to an audit entry. Every state change is audited with who made it; audit
 * text and metadata hold ids, the provider and the status only.
 */

/** Who acts: a club's attendee account, a staff user acting as the club's director (#442), or a conference staff user. */
export type ClubPaymentActor = { accountId: string } | { userId: string; actAsId?: string; viaClubsAdministrator?: true };

export class ClubPaymentError extends Error {
  constructor(
    public readonly code: "NOT_FOUND" | "ALREADY_CONNECTED" | "WRONG_STATE" | "NOT_CONFIGURED" | "PROVIDER_UNAVAILABLE" | "STATE_INVALID" | "DATA_KEY_UNAVAILABLE",
    message: string,
  ) {
    super(message);
    this.name = "ClubPaymentError";
  }
}

export type ClubPaymentConnectionView = {
  id: string;
  organizationId: string;
  provider: ClubPaymentProviderKey;
  status: ClubPaymentStatus;
  businessName: string | null;
  connectedAt: Date;
  approvedAt: Date | null;
  pausedAt: Date | null;
  disconnectedAt: Date | null;
};

/** The columns a view is built from. The token columns are not among them, so a view can never carry one. */
const viewSelect = {
  id: true,
  organizationId: true,
  provider: true,
  status: true,
  businessName: true,
  createdAt: true,
  approvedAt: true,
  pausedAt: true,
  disconnectedAt: true,
} satisfies Prisma.ClubPaymentConnectionSelect;

type ViewRow = Prisma.ClubPaymentConnectionGetPayload<{ select: typeof viewSelect }>;

function toView(row: ViewRow): ClubPaymentConnectionView {
  return {
    id: row.id,
    organizationId: row.organizationId,
    provider: row.provider,
    status: row.status,
    businessName: row.businessName,
    connectedAt: row.createdAt,
    approvedAt: row.approvedAt,
    pausedAt: row.pausedAt,
    disconnectedAt: row.disconnectedAt,
  };
}

function whoColumns(actor: ClubPaymentActor) {
  return "accountId" in actor ? { account: actor.accountId, user: undefined } : { account: undefined, user: actor.userId };
}

function auditActor(actor: ClubPaymentActor) {
  return {
    ...("userId" in actor ? { actorUserId: actor.userId } : {}),
  };
}

function auditWho(actor: ClubPaymentActor) {
  return "accountId" in actor
    ? { actorAttendeeAccountId: actor.accountId }
    : { ...(actor.actAsId ? { actAsId: actor.actAsId } : {}), ...(actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) };
}

/** The club's connection that is not disconnected, if any. */
export async function getLiveConnection(organizationId: string): Promise<ClubPaymentConnectionView | null> {
  const row = await getPrisma().clubPaymentConnection.findFirst({
    where: { organizationId, status: { not: "DISCONNECTED" } },
    select: viewSelect,
  });
  return row ? toView(row) : null;
}

/** A connection by id, for the staff actions. */
async function getConnection(connectionId: string) {
  return getPrisma().clubPaymentConnection.findUnique({ where: { id: connectionId }, select: { ...viewSelect } });
}

/**
 * Whether the club may take a card payment right now: it has an APPROVED connection and still has the Card payments
 * feature on, and the club is an active club. Pausing, disconnecting or switching the feature off changes the answer on
 * the very next call, because nothing is cached. Checkout (#2094) must ask this before every charge.
 */
export async function canClubTakeCardPayments(clubId: string): Promise<boolean> {
  const row = await getPrisma().clubPaymentConnection.findFirst({
    where: {
      organizationId: clubId,
      status: "APPROVED",
      organization: { ...conferenceClubWhere(), clubOptionalFeatures: { some: { featureKey: CARD_PAYMENTS_FEATURE_KEY } } },
    },
    select: { id: true },
  });
  return row !== null;
}

/* ------------------------------ The connect click ------------------------------ */

/** Starts a connection: refuses a club that already has one, and returns the address to send the person to. */
export async function startClubPaymentConnection(
  organizationId: string,
  provider: ClubPaymentProviderKey,
  actor: ClubPaymentActor,
  options: { adapter?: ClubPaymentProviderAdapter | null; now?: Date } = {},
): Promise<{ redirectUrl: string }> {
  const adapter = options.adapter === undefined ? getClubPaymentAdapter(provider) : options.adapter;
  if (!adapter || !adapter.isConfigured()) {
    throw new ClubPaymentError("NOT_CONFIGURED", "Card payment connections are not set up on this site yet. Ask the conference office.");
  }
  if (!sealingAvailable()) {
    throw new ClubPaymentError("DATA_KEY_UNAVAILABLE", "Card payment connections can't be started right now because stored values are locked. Try again in a few minutes.");
  }
  const now = options.now ?? new Date();
  const club = await getPrisma().organization.findUnique({ where: { id: organizationId }, select: { type: true, isActive: true } });
  if (!club || club.type !== "CLUB" || !club.isActive) throw new ClubPaymentError("NOT_FOUND", "That club could not be found.");
  if (await getLiveConnection(organizationId)) {
    throw new ClubPaymentError("ALREADY_CONNECTED", "This club already has a card payment connection. Disconnect it first to connect a different account.");
  }
  const raw = createOpaqueToken();
  const who = whoColumns(actor);
  await getPrisma().clubPaymentOAuthState.create({
    data: {
      stateHash: hashOpaqueToken(raw),
      organizationId,
      provider,
      accountId: who.account ?? null,
      userId: who.user ?? null,
      expiresAt: new Date(now.getTime() + oauthStateMinutes(provider) * 60_000),
    },
  });
  try {
    // PayPal asks its partner service for the sign-in address, so this may take a call and may fail.
    return { redirectUrl: await adapter.authorizeUrl(raw) };
  } catch (error) {
    logWarn("A club card payment sign-in address could not be made", { provider, reason: error instanceof ClubPaymentProviderError ? error.code : "ERROR" });
    throw new ClubPaymentError("PROVIDER_UNAVAILABLE", `${clubPaymentProviderLabels[provider]} could not be started right now. Try again in a few minutes.`);
  }
}

/** The club a live (unused, unexpired) connect state was issued for, so the callback can check who is signed in. Spends nothing. */
export async function findOAuthStateClub(state: string, now = new Date()): Promise<string | null> {
  const row = await getPrisma().clubPaymentOAuthState.findFirst({
    where: { stateHash: hashOpaqueToken(state), usedAt: null, expiresAt: { gt: now } },
    select: { organizationId: true },
  });
  return row?.organizationId ?? null;
}

/** Spends a state without connecting anything (the person said no at the provider). */
export async function spendOAuthState(state: string, now = new Date()): Promise<void> {
  await getPrisma().clubPaymentOAuthState.updateMany({ where: { stateHash: hashOpaqueToken(state), usedAt: null }, data: { usedAt: now } });
}

export type ConnectOutcome = "connected" | "expired" | "failed" | "not-configured" | "denied" | "email-unconfirmed" | "permission-missing";

/**
 * Finishes a connection from the provider's redirect. The state must be one this site issued: unused, unexpired, for this
 * club, this provider and this same person. It is spent the moment it is looked at, so a replay or a wrong-club or
 * wrong-person attempt cannot be tried again. The code is exchanged here, on the server; the new connection waits for the
 * conference to approve it.
 */
export async function completeClubPaymentConnection(
  input: { state: string; code: string; actor: ClubPaymentActor; organizationId: string; provider?: ClubPaymentProviderKey },
  options: { adapter?: ClubPaymentProviderAdapter | null; now?: Date } = {},
): Promise<{ outcome: ConnectOutcome; organizationId: string | null }> {
  const now = options.now ?? new Date();
  const stateHash = hashOpaqueToken(input.state);
  const spent = await getPrisma().clubPaymentOAuthState.updateMany({
    where: { stateHash, usedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  });
  if (spent.count !== 1) return { outcome: "expired", organizationId: null };
  const record = await getPrisma().clubPaymentOAuthState.findUnique({ where: { stateHash } });
  const who = whoColumns(input.actor);
  const provider = input.provider ?? "SQUARE";
  if (
    !record
    || record.organizationId !== input.organizationId
    || record.provider !== provider
    || (record.accountId ?? undefined) !== who.account
    || (record.userId ?? undefined) !== who.user
  ) {
    return { outcome: "expired", organizationId: null };
  }
  const adapter = options.adapter === undefined ? getClubPaymentAdapter(provider) : options.adapter;
  if (!adapter || !adapter.isConfigured()) return { outcome: "not-configured", organizationId: record.organizationId };
  let details: ProviderConnection;
  try {
    details = await adapter.completeConnection(input.code, { state: input.state });
  } catch (error) {
    // A fixed word only: the provider's reply is never logged.
    logWarn("A club card payment connection could not be completed", { provider, reason: error instanceof ClubPaymentProviderError ? error.code : "ERROR" });
    const reason = error instanceof ClubPaymentProviderError ? error.reason : undefined;
    if (reason === "EMAIL_UNCONFIRMED") return { outcome: "email-unconfirmed", organizationId: record.organizationId };
    if (reason === "PERMISSION_MISSING") return { outcome: "permission-missing", organizationId: record.organizationId };
    return { outcome: "failed", organizationId: record.organizationId };
  }
  try {
    await recordConnection(record.organizationId, provider, details, input.actor);
  } catch (error) {
    // Whatever went wrong, the access Square just granted is not kept: give it back. This token was never stored, so
    // only it is revoked, with no database lookup first (the save may have failed because the database is down).
    const race = error instanceof ClubPaymentError;
    // Stripe's access is the account's link to the platform, so it is ended unless another club still uses the account;
    // if that cannot be checked, it is left in place. Square's own token is always the only thing revoked.
    if (provider === "STRIPE") {
      const inUse = await accountInUse(provider, details.accountId).catch(() => true);
      await adapter.revoke(details.accessToken, { onlyThisToken: inUse, accountId: details.accountId }).catch(() => "FAILED");
    } else {
      await adapter.revoke(details.accessToken, { onlyThisToken: true }).catch(() => "FAILED");
    }
    if (race) return { outcome: "failed", organizationId: record.organizationId };
    throw error;
  }
  return { outcome: "connected", organizationId: record.organizationId };
}

/** Whether a live (not disconnected) connection of this provider already uses this provider account, optionally besides one id. */
async function accountInUse(provider: ClubPaymentProviderKey, providerAccountId: string | null, exceptId?: string): Promise<boolean> {
  if (!providerAccountId) return false;
  const other = await getPrisma().clubPaymentConnection.findFirst({
    where: { provider, providerAccountId, status: { not: "DISCONNECTED" }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
    select: { id: true },
  });
  return other !== null;
}

async function recordConnection(organizationId: string, provider: ClubPaymentProviderKey, details: ProviderConnection, actor: ClubPaymentActor) {
  const id = randomUUID();
  const who = whoColumns(actor);
  try {
    await getPrisma().$transaction(async (tx) => {
      await tx.clubPaymentConnection.create({
        data: {
          id,
          organizationId,
          provider,
          status: "PENDING_APPROVAL",
          providerAccountId: details.accountId,
          providerLocationId: details.locationId,
          businessName: details.businessName,
          ...(details.autopayScopes ? { autopayScopesGrantedAt: new Date() } : {}),
          sealedAccessToken: sealAccessToken(id, details.accessToken),
          sealedRefreshToken: details.refreshToken ? sealRefreshToken(id, details.refreshToken) : null,
          tokenExpiresAt: details.expiresAt,
          connectedByAccountId: who.account ?? null,
          connectedByUserId: who.user ?? null,
        },
        select: { id: true },
      });
      await writeAuditLog({
        ...auditActor(actor),
        action: "CLUB_PAYMENT_CONNECTED",
        entityType: "ClubPaymentConnection",
        entityId: id,
        summary: `Connected a ${clubPaymentProviderLabels[provider]} account to the club. It is waiting for conference approval.`,
        metadata: { organizationId, provider, status: "PENDING_APPROVAL", ...auditWho(actor) },
      }, tx);
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ClubPaymentError("ALREADY_CONNECTED", "This club already has a card payment connection.");
    }
    throw error;
  }
}

/* ------------------------- Approve, pause, resume, disconnect ------------------------- */

/**
 * Moves a connection by one of the four actions, as conference staff or, for disconnect only, the club's own director or
 * deputy. A wrong starting status is refused (an approved connection cannot be approved again). The change takes effect on
 * the next `canClubTakeCardPayments` call. Disconnect wipes the stored tokens and then asks the provider to revoke the
 * access, recording whether that worked; the disconnect stands even if the provider cannot be reached.
 */
export async function changeClubPaymentConnection(
  connectionId: string,
  action: ClubPaymentStaffAction,
  actor: ClubPaymentActor,
  options: { organizationId?: string; adapter?: ClubPaymentProviderAdapter | null; now?: Date } = {},
): Promise<ClubPaymentConnectionView> {
  const now = options.now ?? new Date();
  const transition = clubPaymentTransitions[action];
  const who = whoColumns(actor);
  const result = await getPrisma().$transaction(async (tx) => {
    const current = await tx.clubPaymentConnection.findUnique({
      where: { id: connectionId },
      select: { id: true, organizationId: true, provider: true, status: true, sealedAccessToken: true, providerAccountId: true },
    });
    // A club may only reach its own connection; the same answer as a missing one.
    if (!current || (options.organizationId && current.organizationId !== options.organizationId)) {
      throw new ClubPaymentError("NOT_FOUND", "That connection could not be found.");
    }
    if (!canTransition(action, current.status)) {
      throw new ClubPaymentError("WRONG_STATE", "That connection is not in a state where this can be done.");
    }
    const data: Prisma.ClubPaymentConnectionUpdateManyMutationInput = { status: transition.to };
    if (action === "approve") Object.assign(data, { approvedAt: now, approvedByUserId: who.user ?? null });
    if (action === "pause") Object.assign(data, { pausedAt: now, pausedByUserId: who.user ?? null });
    if (action === "resume") Object.assign(data, { pausedAt: null, pausedByUserId: null });
    if (action === "disconnect") {
      Object.assign(data, {
        disconnectedAt: now,
        disconnectedByAccountId: who.account ?? null,
        disconnectedByUserId: who.user ?? null,
        sealedAccessToken: null,
        sealedRefreshToken: null,
        tokenExpiresAt: null,
        revokeOutcome: "NOT_ATTEMPTED",
      });
    }
    // Compare-and-set on the status read above, so two staff clicking at once cannot both win.
    const changed = await tx.clubPaymentConnection.updateMany({ where: { id: connectionId, status: current.status }, data });
    if (changed.count !== 1) throw new ClubPaymentError("WRONG_STATE", "That connection was just changed by someone else. Reload and try again.");
    // A disconnected account is never charged again (#2366): every permission to charge it ends here.
    if (action === "disconnect") await stopClubAutopays(tx, { connectionId }, "DISCONNECTED", now);
    await writeAuditLog({
      ...auditActor(actor),
      action: `CLUB_PAYMENT_${action.toUpperCase()}`,
      entityType: "ClubPaymentConnection",
      entityId: connectionId,
      summary: `${actionPast[action]} the club's ${clubPaymentProviderLabels[current.provider]} card payment connection.`,
      metadata: { organizationId: current.organizationId, provider: current.provider, from: current.status, to: transition.to, ...auditWho(actor) },
    }, tx);
    return { provider: current.provider, organizationId: current.organizationId, sealedAccessToken: current.sealedAccessToken, providerAccountId: current.providerAccountId };
  });

  if (action === "pause" || action === "disconnect") {
    if (result.provider === "PAYPAL") await closeOpenPayPalOrders(connectionId, now);
    else await expireOpenStripeCheckouts(connectionId);
  }
  if (action === "disconnect") await revokeAfterDisconnect(connectionId, result, actor, options.adapter);
  const view = await getConnection(connectionId);
  if (!view) throw new ClubPaymentError("NOT_FOUND", "That connection could not be found.");
  return toView(view);
}

const actionPast: Record<ClubPaymentStaffAction, string> = {
  approve: "Approved",
  pause: "Paused",
  resume: "Resumed",
  disconnect: "Disconnected",
};

/** After the disconnect has committed (tokens already wiped), asks the provider to revoke, and records the outcome. */
async function revokeAfterDisconnect(
  connectionId: string,
  held: { provider: ClubPaymentProviderKey; organizationId: string; sealedAccessToken: string | null; providerAccountId: string | null },
  actor: ClubPaymentActor,
  adapterOverride: ClubPaymentProviderAdapter | null | undefined,
) {
  let outcome: "REVOKED" | "FAILED" | "NOT_ATTEMPTED" = "NOT_ATTEMPTED";
  const adapter = adapterOverride === undefined ? getClubPaymentAdapter(held.provider) : adapterOverride;
  if (adapter && held.sealedAccessToken) {
    try {
      outcome = await adapter.revoke(openAccessToken(connectionId, held.sealedAccessToken), { onlyThisToken: await accountInUse(held.provider, held.providerAccountId, connectionId), ...(held.provider === "STRIPE" ? { accountId: held.providerAccountId } : {}) });
    } catch {
      // Nothing from the error is logged: it could hold the stored value's context.
      logWarn("A club card payment connection could not be revoked at the provider", { provider: held.provider });
      outcome = "FAILED";
    }
  }
  await getPrisma().clubPaymentConnection.update({ where: { id: connectionId }, data: { revokeOutcome: outcome }, select: { id: true } });
  await writeAuditLog({
    ...auditActor(actor),
    action: outcome === "REVOKED" ? "CLUB_PAYMENT_ACCESS_REVOKED" : "CLUB_PAYMENT_ACCESS_REVOKE_NOT_CONFIRMED",
    entityType: "ClubPaymentConnection",
    entityId: connectionId,
    summary: outcome === "REVOKED"
      ? `${clubPaymentProviderLabels[held.provider]} confirmed the card payment access was revoked.`
      : `${clubPaymentProviderLabels[held.provider]} did not confirm the revoke. The connection is disconnected here and the stored access was deleted.`,
    metadata: { organizationId: held.organizationId, provider: held.provider, revokeOutcome: outcome, ...auditWho(actor) },
  });
}

/* ------------------------------------ Staff list ------------------------------------ */

export type StaffConnectionRow = ClubPaymentConnectionView & { clubName: string; sponsoringChurch: string | null };

/** Every connection for the conference page: club, provider, business name, status and dates. No totals, no credentials. */
export async function listConnectionsForStaff(limitDisconnected = 100): Promise<{ active: StaffConnectionRow[]; disconnected: StaffConnectionRow[] }> {
  const include = { organization: { select: { name: true, parentOrganization: { select: { name: true } } } } };
  const [active, disconnected] = await Promise.all([
    getPrisma().clubPaymentConnection.findMany({
      where: { status: { not: "DISCONNECTED" } },
      select: { ...viewSelect, ...include },
      orderBy: [{ status: "asc" }, { createdAt: "desc" }],
      take: 500,
    }),
    getPrisma().clubPaymentConnection.findMany({
      where: { status: "DISCONNECTED" },
      select: { ...viewSelect, ...include },
      orderBy: { disconnectedAt: "desc" },
      take: limitDisconnected,
    }),
  ]);
  const shape = (row: (typeof active)[number]): StaffConnectionRow => ({
    ...toView(row),
    clubName: row.organization.name,
    sponsoringChurch: row.organization.parentOrganization?.name ?? null,
  });
  return { active: active.map(shape), disconnected: disconnected.map(shape) };
}

/* ------------------------------------ Token renewal ------------------------------------ */

const RENEWAL_BATCH = 10;
const RENEWAL_BUDGET_MS = 30_000;

export type RenewalSummary = { checked: number; renewed: number; failed: number };

/**
 * Renews the tokens of connections that are close to expiring, for the scheduled sweep. Only a connection that is not
 * disconnected and still holds a refresh token is touched; each renewal replaces the stored tokens only if the row still
 * holds the refresh token it started from (so a disconnect in the meantime wins). A failure is counted and logged as a
 * fixed word; the connection stays as it is and is tried again on the next sweep. Never throws for one bad row.
 */
export async function renewDueClubPaymentTokens(options: { now?: Date; limit?: number; budgetMs?: number; clock?: () => number; adapterFor?: (provider: string) => ClubPaymentProviderAdapter | null } = {}): Promise<RenewalSummary> {
  const now = options.now ?? new Date();
  const adapterFor = options.adapterFor ?? getClubPaymentAdapter;
  const horizon = new Date(now.getTime() + 8 * 86_400_000);
  // Tidy up connect clicks that expired more than a day ago; they hold only a hash and are of no further use.
  await getPrisma().clubPaymentOAuthState.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 86_400_000) } } });
  const rows = await getPrisma().clubPaymentConnection.findMany({
    where: {
      status: { not: "DISCONNECTED" },
      sealedRefreshToken: { not: null },
      tokenExpiresAt: { not: null, lt: horizon },
    },
    select: { id: true, provider: true, tokenExpiresAt: true, sealedRefreshToken: true },
    orderBy: { tokenExpiresAt: "asc" },
    take: options.limit ?? RENEWAL_BATCH,
  });
  const summary: RenewalSummary = { checked: 0, renewed: 0, failed: 0 };
  // A sweep has other work to do: stop starting renewals once about 30 seconds are used (the rest wait for the next sweep).
  const clock = options.clock ?? Date.now;
  const started = clock();
  const budgetMs = options.budgetMs ?? RENEWAL_BUDGET_MS;
  for (const row of rows) {
    if (clock() - started >= budgetMs) break;
    if (!tokenNeedsRenewal(row.tokenExpiresAt, now) || !row.sealedRefreshToken) continue;
    summary.checked += 1;
    const adapter = adapterFor(row.provider);
    if (!adapter) {
      summary.failed += 1;
      continue;
    }
    try {
      const fresh = await adapter.renew(openRefreshToken(row.id, row.sealedRefreshToken));
      const stored = await getPrisma().clubPaymentConnection.updateMany({
        where: { id: row.id, status: { not: "DISCONNECTED" }, sealedRefreshToken: row.sealedRefreshToken },
        data: {
          sealedAccessToken: sealAccessToken(row.id, fresh.accessToken),
          sealedRefreshToken: fresh.refreshToken ? sealRefreshToken(row.id, fresh.refreshToken) : null,
          tokenExpiresAt: fresh.expiresAt,
        },
      });
      if (stored.count === 1) summary.renewed += 1;
    } catch (error) {
      summary.failed += 1;
      logWarn("A club card payment token could not be renewed", { provider: row.provider, reason: error instanceof ClubPaymentProviderError ? error.code : "ERROR" });
    }
  }
  return summary;
}
