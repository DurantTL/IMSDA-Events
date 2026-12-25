import "server-only";

import type { AccountTokenPurpose, GlobalRole, Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { hashPassword, spendPasswordCheck, verifyPassword } from "@/modules/access/passwords";
import { createDatabaseSession, revokeDatabaseSession } from "@/modules/access/session-store";
import { mfaGateFor, mfaSubjectFromUser, requiresMfa } from "@/modules/access/mfa-rules";
import { unionAdministratorFromGrant } from "@/modules/access/union-copy";
import { createOpaqueToken, hashOpaqueToken } from "@/modules/access/tokens";
import { linkAttendeeSideAtActivation } from "@/modules/account-merge/staff-attendee-link";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { scheduleLockoutEmails } from "@/modules/communications/lockout-email";

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
export const RESET_LIFETIME_MINUTES = 30;
/**
 * An invitation may sit unopened over a weekend, so it outlives a reset link —
 * but it still expires.
 */
export const ACTIVATION_LIFETIME_MINUTES = 7 * 24 * 60;

export type AccountTokenIssue = {
  token: string;
  purpose: AccountTokenPurpose;
  expiresAt: Date;
};

/**
 * A correct password is not, on its own, a session.
 *
 * For an account that carries a second factor — or that must, by role, and has
 * not enrolled one — this returns a gate instead. The caller turns that into a
 * challenge. Nothing downstream ever sees a session that skipped the gate.
 */
export type PasswordAuthentication =
  | {
      outcome: "session";
      userId: string;
      globalRole: GlobalRole | null;
      session: { token: string; expiresAt: Date };
    }
  | { outcome: "mfa"; userId: string; gate: "challenge" | "enrol" }
  /**
   * A privileged account whose only second factor is a passkey (#429). The
   * password alone can't finish sign-in, and it can't enrol an authenticator
   * either — that would let a phished password stand in for the passkey.
   */
  | { outcome: "passkey_required"; userId: string }
  /** A password reset removed the only second step: a system administrator has to reset two-step sign-in first. */
  | { outcome: "two_step_reset_required"; userId: string };

export const TWO_STEP_RESET_REQUIRED_MESSAGE =
  "Your password was reset, which removed your passkeys. A system administrator must reset your two-step sign-in before you can sign in.";

export async function authenticateWithPassword(
  email: string,
  password: string,
  userAgent: string | null,
): Promise<PasswordAuthentication | null> {
  const normalizedEmail = email.trim().toLowerCase();
  const user = await getPrisma().user.findUnique({
    where: { email: normalizedEmail },
    select: {
      id: true,
      accountStatus: true,
      globalRole: true,
      memberships: { where: { status: "ACTIVE" }, select: { role: true } },
      clubsAdministratorGrant: { select: { revokedAt: true } },
      youthAdministratorGrant: { select: { revokedAt: true } },
      unionAdministratorGrant: { select: { revokedAt: true } },
      mfaEnrollment: { select: { status: true } },
      passkeys: { where: { revokedAt: null }, select: { id: true }, take: 1 },
      credential: {
        select: { id: true, passwordHash: true, failedAttempts: true, lockedUntil: true, disabledAt: true, secondStepHeldAt: true },
      },
    },
  });

  if (!user?.credential) {
    await spendPasswordCheck(password);
    return null;
  }

  // A pending account holds a random hash that nobody knows. Rejecting it here
  // keeps that state explicit rather than relying on the hash being unguessable.
  if (user.accountStatus !== "ACTIVE") {
    await spendPasswordCheck(password);
    return null;
  }

  if (!(await checkPasswordWithLockout(user.credential, user.id, password))) return null;

  return finishPasswordSignIn(user, userAgent);
}

type SignInFacts = {
  id: string;
  globalRole: GlobalRole | null;
  memberships: ReadonlyArray<{ role: string }>;
  clubsAdministratorGrant: { revokedAt: Date | null } | null;
  youthAdministratorGrant: { revokedAt: Date | null } | null;
  unionAdministratorGrant?: { revokedAt: Date | null } | null;
  mfaEnrollment: { status: "PENDING" | "ACTIVE" } | null;
  passkeys: ReadonlyArray<{ id: string }>;
  credential?: { secondStepHeldAt?: Date | null } | null;
};

/**
 * Turns a correct password into a gate or a session. The roles read before the
 * (slow) password check can be stale by now: a Clubs Administrator grant, an
 * event membership or a system administrator grant may have landed in between.
 * So the roles, enrolment and passkeys are read again immediately before the
 * session is minted and the gate is recomputed from that fresh read, the same
 * way `passkeys.ts` re-reads before minting. A password-only session is never
 * created for an account that has become two-step-required.
 */
async function finishPasswordSignIn(earlier: SignInFacts, userAgent: string | null): Promise<PasswordAuthentication | null> {
  // The union's copy setting is read only for an account that holds a Union Admin grant (#2365).
  const gateFor = async (facts: SignInFacts) => mfaGateFor(mfaSubjectFromUser(facts, await unionAdministratorFromGrant(facts.unionAdministratorGrant)), facts.mfaEnrollment);
  const earlierGate = await gateFor(earlier);
  const gateResult = (facts: SignInFacts, gate: ReturnType<typeof mfaGateFor>): PasswordAuthentication | null => {
    // A passkey is this account's second factor: sign in with it, not by
    // enrolling a new authenticator on the strength of the password (#429).
    if (gate.kind === "enrol" && facts.passkeys.length > 0) return { outcome: "passkey_required", userId: facts.id };
    if (gate.kind === "enrol" && facts.credential?.secondStepHeldAt) return { outcome: "two_step_reset_required", userId: facts.id };
    if (gate.kind !== "not_required") return { outcome: "mfa", userId: facts.id, gate: gate.kind };
    return null;
  };
  // Only a "not required" decision can lead to a session; the others never mint one, so no re-read is needed.
  const gated = gateResult(earlier, earlierGate);
  if (gated) return gated;

  // Fail closed: an account that vanished mid sign-in gets no session.
  const user = await readSignInFacts(earlier.id);
  if (!user) return null;
  const fresh = gateResult(user, await gateFor(user));
  if (fresh) return fresh;

  const session = await createDatabaseSession(user.id, userAgent);
  // A grant can still commit between that read and the insert. Check once more; if the account has become
  // two-step-required, end the session just made and hand back the gate, so no password-only session escapes.
  const after = await readSignInFacts(user.id);
  const afterGate = after ? gateResult(after, await gateFor(after)) : null;
  if (!after || afterGate) {
    await revokeDatabaseSession(session.token);
    return after ? afterGate : null;
  }
  return { outcome: "session", userId: user.id, globalRole: after.globalRole, session };
}

async function readSignInFacts(userId: string): Promise<SignInFacts | null> {
  return getPrisma().user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      globalRole: true,
      memberships: { where: { status: "ACTIVE" }, select: { role: true } },
      clubsAdministratorGrant: { select: { revokedAt: true } },
      youthAdministratorGrant: { select: { revokedAt: true } },
      unionAdministratorGrant: { select: { revokedAt: true } },
      mfaEnrollment: { select: { status: true } },
      passkeys: { where: { revokedAt: null }, select: { id: true }, take: 1 },
      credential: { select: { secondStepHeldAt: true } },
    },
  });
}

type LockableCredential = {
  id: string;
  passwordHash: string;
  failedAttempts: number;
  lockedUntil: Date | null;
  disabledAt: Date | null;
};

/**
 * The one password check, shared by sign-in and by the confirm-it's-you step
 * on sign-in changes (#429): a disabled or locked credential never verifies,
 * a wrong password counts toward the lockout, and a right one clears it.
 *
 * The lockout email (#456) is scheduled from here, the one place both
 * callers cross through, and only by the request that wins the conditional
 * claim on the not-locked -> locked transition: the counter is incremented
 * atomically, and the lock is set by an `updateMany` that only matches while
 * the counter is at the threshold and no live lock stands. Setting the lock
 * resets the counter, so a re-lock after expiry needs five new wrong
 * passwords. The email itself runs after the response (`after()`), so the
 * locking attempt is indistinguishable from any other failure.
 */
async function checkPasswordWithLockout(credential: LockableCredential, userId: string, password: string) {
  const result = await verifyPasswordNoCount(credential, password);
  if (result === "wrong") await countPasswordMiss(credential, userId);
  return result === "ok";
}

/**
 * Verification without counting (#554 slice c). Still exactly ONE password
 * derivation whatever the answer. "blocked" is a locked or disabled credential
 * (no derivation result is used); "wrong" has NOT been counted yet: the caller
 * decides, by calling {@link countPasswordMiss}. A right password clears the
 * counter, as it always has.
 */
async function verifyPasswordNoCount(credential: LockableCredential, password: string): Promise<"ok" | "wrong" | "blocked"> {
  if (credential.disabledAt || (credential.lockedUntil && credential.lockedUntil > new Date())) {
    await spendPasswordCheck(password);
    return "blocked";
  }
  if (!(await verifyPassword(password, credential.passwordHash))) return "wrong";
  await getPrisma().authCredential.update({
    where: { id: credential.id },
    data: { failedAttempts: 0, lockedUntil: null },
  });
  return "ok";
}

async function countPasswordMiss(credential: LockableCredential, userId: string) {
  const now = new Date();
  // Counted only while no live lock stands, so wrong passwords that raced
  // past the check above while another request set the lock cannot re-arm
  // the counter for the next lock (#456 re-review).
  const counted = await getPrisma().authCredential.updateMany({
    where: { id: credential.id, OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] },
    data: { failedAttempts: { increment: 1 } },
  });
  if (counted.count === 1) {
    const lockedUntil = new Date(now.getTime() + LOCK_MINUTES * 60 * 1000);
    const claimed = await getPrisma().authCredential.updateMany({
      where: {
        id: credential.id,
        failedAttempts: { gte: MAX_FAILED_ATTEMPTS },
        OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }],
      },
      data: { lockedUntil, failedAttempts: 0 },
    });
    if (claimed.count === 1) {
      scheduleLockoutEmails({
        audience: "STAFF",
        kind: "PASSWORD",
        accountUserId: userId,
        lockedUntil,
        now,
      });
    }
  }
}

export type StaffPasswordCheck =
  | { kind: "unavailable" }
  | { kind: "wrong"; countMiss: () => Promise<void> }
  /** `complete` is null when the account vanished mid sign-in: refused, never a session. */
  | { kind: "ok"; complete: (userAgent: string | null) => Promise<PasswordAuthentication | null> };

/**
 * The staff password check for the single sign-in (#554 slice c): the same
 * lookup, the same pending/locked/disabled rules and exactly one derivation as
 * {@link authenticateWithPassword}, but a wrong password is NOT counted here and
 * no session or challenge is made. The caller counts the miss only when the
 * attendee side did not succeed, and calls `complete` only on "ok".
 * `authenticateWithPassword` itself is unchanged for `/api/auth/login`.
 */
export async function checkStaffPasswordNoCount(email: string, password: string): Promise<StaffPasswordCheck> {
  const normalizedEmail = email.trim().toLowerCase();
  const user = await getPrisma().user.findUnique({
    where: { email: normalizedEmail },
    select: {
      id: true,
      accountStatus: true,
      globalRole: true,
      memberships: { where: { status: "ACTIVE" }, select: { role: true } },
      clubsAdministratorGrant: { select: { revokedAt: true } },
      youthAdministratorGrant: { select: { revokedAt: true } },
      unionAdministratorGrant: { select: { revokedAt: true } },
      mfaEnrollment: { select: { status: true } },
      passkeys: { where: { revokedAt: null }, select: { id: true }, take: 1 },
      credential: {
        select: { id: true, passwordHash: true, failedAttempts: true, lockedUntil: true, disabledAt: true, secondStepHeldAt: true },
      },
    },
  });
  if (!user?.credential || user.accountStatus !== "ACTIVE") {
    await spendPasswordCheck(password);
    return { kind: "unavailable" };
  }
  const credential = user.credential;
  const result = await verifyPasswordNoCount(credential, password);
  if (result === "blocked") return { kind: "unavailable" };
  if (result === "wrong") return { kind: "wrong", countMiss: () => countPasswordMiss(credential, user.id) };
  return {
    kind: "ok",
    complete: (userAgent) => finishPasswordSignIn(user, userAgent),
  };
}

/**
 * Re-checks a signed-in staff member's current password, for a change to how
 * the account signs in (#429). Runs through exactly the same verification and
 * lockout counter as {@link authenticateWithPassword}; it never issues a
 * session and never reveals why it failed.
 */
export async function verifyCurrentPassword(userId: string, password: string): Promise<boolean> {
  const user = await getPrisma().user.findUnique({
    where: { id: userId },
    select: {
      accountStatus: true,
      credential: {
        select: { id: true, passwordHash: true, failedAttempts: true, lockedUntil: true, disabledAt: true },
      },
    },
  });
  if (!user?.credential || user.accountStatus !== "ACTIVE") {
    await spendPasswordCheck(password);
    return false;
  }
  return checkPasswordWithLockout(user.credential, userId, password);
}

/**
 * Issues the one-time token that lets someone set a password. An account that
 * has never been activated gets an activation token with a longer life; an
 * active account gets a reset token. Both are stored as a hash only and both
 * are completed by {@link resetPassword}.
 */
export async function issueAccountToken(
  email: string,
  options: { purpose?: AccountTokenPurpose; now?: Date } = {},
): Promise<AccountTokenIssue | null> {
  const normalizedEmail = email.trim().toLowerCase();
  const user = await getPrisma().user.findUnique({
    where: { email: normalizedEmail },
    select: { id: true, accountStatus: true, credential: { select: { disabledAt: true } } },
  });

  await spendPasswordCheck(normalizedEmail);

  if (!user?.credential || user.credential.disabledAt) {
    return null;
  }

  return issueAccountTokenForUser(user.id, {
    purpose: options.purpose
      ?? (user.accountStatus === "PENDING_ACTIVATION" ? "ACCOUNT_ACTIVATION" : "PASSWORD_RESET"),
    now: options.now,
  });
}

/**
 * Issues against a known user id, skipping the address lookup and the dummy
 * password work that only exists to keep {@link issueAccountToken} constant
 * time for an unknown address. Email delivery calls this at send time so the
 * raw token never has to be stored in the outbox alongside the message.
 */
export async function issueAccountTokenForUser(
  userId: string,
  options: { purpose: AccountTokenPurpose; now?: Date },
): Promise<AccountTokenIssue> {
  const lifetimeMinutes = options.purpose === "ACCOUNT_ACTIVATION"
    ? ACTIVATION_LIFETIME_MINUTES
    : RESET_LIFETIME_MINUTES;

  const token = createOpaqueToken();
  const now = options.now ?? new Date();
  const expiresAt = new Date(now.getTime() + lifetimeMinutes * 60 * 1000);
  await getPrisma().$transaction([
    getPrisma().passwordResetToken.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: now },
    }),
    getPrisma().passwordResetToken.create({
      data: { userId, tokenHash: hashOpaqueToken(token), purpose: options.purpose, expiresAt },
    }),
  ]);
  return { token, purpose: options.purpose, expiresAt };
}

/**
 * Retires a token that was issued but never handed over — an email that failed
 * definitively, for instance. Spending it is safe to repeat.
 */
export async function revokeAccountToken(token: string, now = new Date()) {
  await getPrisma().passwordResetToken.updateMany({
    where: { tokenHash: hashOpaqueToken(token), usedAt: null },
    data: { usedAt: now },
  });
}

/** Back-compatible wrapper: returns the raw token only. */
export async function issuePasswordReset(email: string) {
  return (await issueAccountToken(email))?.token ?? null;
}

/**
 * Describes a live token: what it is for, and whose account it belongs to. An
 * unknown, used, or expired token is reported the same way — null.
 *
 * `owner` is for server-side use only — the password policy rejects a password
 * containing the account holder's name or address, which it cannot do without
 * knowing them. It must not be sent to the browser; the page that consumes a
 * token reads `purpose` alone.
 */
export async function describeAccountToken(token: string) {
  const record = await getPrisma().passwordResetToken.findUnique({
    where: { tokenHash: hashOpaqueToken(token) },
    select: {
      purpose: true,
      expiresAt: true,
      usedAt: true,
      user: { select: { email: true, displayName: true } },
    },
  });
  if (!record || record.usedAt || record.expiresAt <= new Date()) return null;
  return {
    purpose: record.purpose,
    owner: {
      email: record.user?.email ?? null,
      displayName: record.user?.displayName ?? null,
    },
  };
}

/**
 * Returns false for a link that no longer works, and "held" when the password changed but sign-in now waits for a
 * system administrator (see `holdSignInWithoutSecondStep`). Only the holder of a working link gets that answer.
 */
export async function resetPassword(token: string, password: string): Promise<boolean | "held"> {
  const tokenHash = hashOpaqueToken(token);
  const reset = await getPrisma().passwordResetToken.findUnique({
    where: { tokenHash },
    select: { id: true, userId: true, expiresAt: true, usedAt: true, purpose: true },
  });
  if (!reset || reset.usedAt || reset.expiresAt <= new Date()) return false;

  const passwordHash = await hashPassword(password);
  const now = new Date();
  return getPrisma().$transaction(async (tx) => {
    const claimed = await tx.passwordResetToken.updateMany({
      where: { id: reset.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) return false;
    await tx.authCredential.update({
      where: { userId: reset.userId },
      data: { passwordHash, passwordUpdatedAt: now, failedAttempts: 0, lockedUntil: null },
    });
    // Choosing a password is what activates an invited account. Doing it here
    // means the two can never drift apart.
    const activated = await tx.user.updateMany({
      where: { id: reset.userId, accountStatus: "PENDING_ACTIVATION" },
      data: { accountStatus: "ACTIVE", activatedAt: now },
    });
    // One account per person (#554, ADR 0013 decision 4): a staff member who just
    // activated gets a verified, linked attendee account. Runs only
    // for a real activation (not a reset).
    if (activated.count === 1) await linkAttendeeSideAtActivation(tx, reset.userId, now);
    await tx.userSession.updateMany({
      where: { userId: reset.userId, revokedAt: null },
      data: { revokedAt: now },
    });
    // Check-in stations (#892) hold their own cookie, so they end with the sessions.
    await tx.checkInStation.updateMany({
      where: { startedByUserId: reset.userId, revokedAt: null, stoppedAt: null },
      data: { revokedAt: now },
    });
    // A reset (often after a suspected compromise) removes every way in, not
    // only the password: staff passkeys are revoked too, and added again after
    // signing in (#453). A password lockout still blocks passkey sign-in.
    const passkeys = await tx.userPasskey.updateMany({
      where: { userId: reset.userId, revokedAt: null },
      data: { revokedAt: now },
    });
    if (passkeys.count > 0) {
      await writeAuditLog({
        actorUserId: reset.userId,
        action: "USER_PASSKEYS_REVOKED_ON_PASSWORD_RESET",
        entityType: "User",
        entityId: reset.userId,
        summary: `Password reset revoked ${passkeys.count} staff passkey${passkeys.count === 1 ? "" : "s"}.`,
        metadata: { passkeysRevoked: passkeys.count },
      }, tx);
      // Activation is the first password, not a reset.
      if (activated.count === 0 && await holdSignInWithoutSecondStep(tx, reset.userId, now)) return "held" as const;
    }
    return true;
  });
}

/**
 * After a reset has removed someone's passkeys: if their account requires two-step sign-in and has no confirmed
 * authenticator, the new password must not be enough to set up a new second step. Sign-in waits until a system
 * administrator resets two-step sign-in (People & access, or `npm run admin:reset-mfa` on the server).
 */
async function holdSignInWithoutSecondStep(tx: Prisma.TransactionClient, userId: string, now: Date) {
  const account = await tx.user.findUnique({
    where: { id: userId },
    select: {
      globalRole: true,
      memberships: { where: { status: "ACTIVE" }, select: { role: true } },
      clubsAdministratorGrant: { select: { revokedAt: true } },
      youthAdministratorGrant: { select: { revokedAt: true } },
      unionAdministratorGrant: { select: { revokedAt: true } },
      mfaEnrollment: { select: { status: true } },
    },
  });
  if (!account || account.mfaEnrollment?.status === "ACTIVE") return false;
  if (!requiresMfa(mfaSubjectFromUser(account, await unionAdministratorFromGrant(account.unionAdministratorGrant, tx)))) return false;
  await tx.authCredential.update({ where: { userId }, data: { secondStepHeldAt: now } });
  // A half-finished sign-in from before the reset ends with it.
  await tx.mfaChallenge.updateMany({ where: { userId, consumedAt: null }, data: { consumedAt: now } });
  await writeAuditLog({
    actorUserId: userId,
    action: "STAFF_SIGN_IN_HELD_FOR_TWO_STEP_RESET",
    entityType: "User",
    entityId: userId,
    summary: "A password reset removed the only second step. Sign-in waits for a system administrator to reset two-step sign-in.",
    metadata: {},
  }, tx);
  return true;
}
