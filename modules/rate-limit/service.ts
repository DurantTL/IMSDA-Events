import "server-only";

import {
  getRateLimitConfiguration,
  mergeRateLimitOutcomes,
  hashRateLimitIdentifier,
  rateLimitClientIdentityHash,
  rateLimitSubjectHash,
  type RateLimitConfiguration,
  type RateLimitOutcome,
} from "@/modules/rate-limit/domain";
import { logError } from "@/lib/logger";
import {
  enforceRateLimitRules,
  refundRateLimitRule,
  type RateLimitRule,
} from "@/modules/rate-limit/repository";

const fifteenMinutes = 15 * 60;
const oneHour = 60 * 60;

type RuleInput = {
  policy: string;
  limit: number;
  windowSeconds: number;
  identifierHashes: string[];
};

function rule(
  input: RuleInput,
  configuration: RateLimitConfiguration,
): RateLimitRule {
  return {
    policy: input.policy,
    limit: input.limit,
    windowSeconds: input.windowSeconds,
    subjectHash: rateLimitSubjectHash(
      input.policy,
      input.identifierHashes,
      configuration,
    ),
  };
}

async function evaluate(
  inputs: RuleInput[],
  configuration = getRateLimitConfiguration(),
): Promise<RateLimitOutcome> {
  return enforceRateLimitRules(
    inputs.map((input) => rule(input, configuration)),
  );
}

function requestIdentities(
  request: Request,
  configuration: RateLimitConfiguration,
) {
  return {
    client: rateLimitClientIdentityHash(request, configuration),
  };
}

/**
 * Staff sign-in budgets, per 15 minutes (#825). Every attempt is charged,
 * successful or not. A check-in desk signs one staff account in on 2-4 phones
 * and tablets at once, often behind one venue Wi-Fi or carrier-grade NAT
 * address, and a typo or two must not lock the fourth device out on arrival
 * morning. The real brute-force guards are the five-wrong-passwords account
 * lockout and the three-wrong-codes second-step lock, not these counts.
 */
export const staffLoginBudgets = { client: 60, account: 20, clientAccount: 12 } as const;

export async function checkLoginClientRateLimit(request: Request) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([{
    policy: "auth.login.client",
    limit: staffLoginBudgets.client,
    windowSeconds: fifteenMinutes,
    identifierHashes: [client],
  }], configuration);
}

export async function checkLoginAccountRateLimit(
  request: Request,
  email: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier(
    "staff-email",
    email.trim().toLowerCase(),
    configuration,
  );
  return evaluate([
    {
      policy: "auth.login.account",
      limit: staffLoginBudgets.account,
      windowSeconds: fifteenMinutes,
      identifierHashes: [account],
    },
    {
      policy: "auth.login.client-account",
      limit: staffLoginBudgets.clientAccount,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client, account],
    },
  ], configuration);
}

export async function checkPasswordResetClientRateLimit(request: Request) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([{
    policy: "auth.password-reset.client",
    limit: 10,
    windowSeconds: oneHour,
    identifierHashes: [client],
  }], configuration);
}

export async function checkPasswordResetAccountRateLimit(
  request: Request,
  email: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier(
    "staff-email",
    email.trim().toLowerCase(),
    configuration,
  );
  return evaluate([
    {
      policy: "auth.password-reset.account",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [account],
    },
    {
      policy: "auth.password-reset.client-account",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [client, account],
    },
  ], configuration);
}

/**
 * Attendee sign-up is a public, unauthenticated endpoint that sends email to
 * an address chosen by whoever calls it — the most abusable surface the platform
 * has (ADR 0003). The per-address limit is the one that matters: without it,
 * sign-up is a way to mail a stranger repeatedly, and the fact that the platform
 * would not create an account for them is no comfort to the person receiving it.
 */
export async function checkAttendeeSignUpRateLimit(
  request: Request,
  email: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier(
    "attendee-email",
    email.trim().toLowerCase(),
    configuration,
  );
  return evaluate([
    {
      policy: "attendee.sign-up.client",
      limit: 10,
      windowSeconds: oneHour,
      identifierHashes: [client],
    },
    {
      policy: "attendee.sign-up.account",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [account],
    },
    {
      policy: "attendee.sign-up.client-account",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [client, account],
    },
  ], configuration);
}

/**
 * Guessing the emailed code. The token's own attempt ceiling already stops a
 * sustained attack on one verification; this stops someone working through many
 * verifications, or reissuing to reset the ceiling.
 */
export async function checkAttendeeVerificationRateLimit(request: Request) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([{
    policy: "attendee.verify.client",
    limit: 20,
    windowSeconds: fifteenMinutes,
    identifierHashes: [client],
  }], configuration);
}

export async function checkAttendeeEditStepUpRateLimit(
  request: Request,
  accountId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier(
    "attendee-edit-step-up",
    accountId,
    configuration,
  );
  return evaluate([
    {
      policy: "attendee.edit-step-up.client",
      limit: 10,
      windowSeconds: oneHour,
      identifierHashes: [client],
    },
    {
      policy: "attendee.edit-step-up.account",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [account],
    },
  ], configuration);
}

/**
 * The other public, unauthenticated, email-sending attendee endpoint, and held
 * tighter than sign-up: nobody legitimately needs three password resets an
 * hour, and each request retires the previous code, so an unlimited one is also
 * a way to keep a real owner's reset perpetually out of date.
 */
export async function checkAttendeePasswordResetRateLimit(
  request: Request,
  email: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier(
    "attendee-email",
    email.trim().toLowerCase(),
    configuration,
  );
  return evaluate([
    {
      policy: "attendee.password-reset.client",
      limit: 10,
      windowSeconds: oneHour,
      identifierHashes: [client],
    },
    {
      policy: "attendee.password-reset.account",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [account],
    },
    {
      policy: "attendee.password-reset.client-account",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [client, account],
    },
  ], configuration);
}

/**
 * Direct access accepts two pieces of registration knowledge and returns a
 * private bearer link. The combined subject bucket limits broad guessing.
 */
export async function checkRegistrationCodeAccessRateLimit(
  request: Request,
  input: { email: string; confirmationCode: string },
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const email = hashRateLimitIdentifier(
    "registration-code-access-email",
    input.email.trim().toLowerCase(),
    configuration,
  );
  const confirmationCode = hashRateLimitIdentifier(
    "registration-code-access-code",
    input.confirmationCode.trim().toUpperCase(),
    configuration,
  );
  const pair = hashRateLimitIdentifier(
    "registration-code-access-pair",
    `${input.confirmationCode.trim().toUpperCase()}\u0000${input.email.trim().toLowerCase()}`,
    configuration,
  );
  return evaluate([
    {
      policy: "registration.code-access.client",
      limit: 10,
      windowSeconds: oneHour,
      identifierHashes: [client],
    },
    {
      policy: "registration.code-access.email",
      limit: 5,
      windowSeconds: oneHour,
      identifierHashes: [email],
    },
    {
      policy: "registration.code-access.code",
      limit: 5,
      windowSeconds: oneHour,
      identifierHashes: [confirmationCode],
    },
    {
      policy: "registration.code-access.pair",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [pair],
    },
    {
      policy: "registration.code-access.client-email",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [client, email],
    },
    {
      policy: "registration.code-access.client-code",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [client, confirmationCode],
    },
    {
      policy: "registration.code-access.client-pair",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [client, pair],
    },
  ], configuration);
}

export async function checkRegistrationRecoveryRateLimit(
  request: Request,
  email: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const recoverySubject = hashRateLimitIdentifier(
    "registration-recovery-email",
    email.trim().toLowerCase(),
    configuration,
  );
  return evaluate([
    {
      policy: "registration.recovery.client",
      limit: 10,
      windowSeconds: oneHour,
      identifierHashes: [client],
    },
    {
      policy: "registration.recovery.subject",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [recoverySubject],
    },
    {
      policy: "registration.recovery.client-subject",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [client, recoverySubject],
    },
  ], configuration);
}

/**
 * Starting a Google sign-in costs nothing here but a redirect, so the limit is
 * loose. It exists so a script cannot mint handoff cookies indefinitely.
 */
export async function checkAttendeeOAuthStartRateLimit(request: Request) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([{
    policy: "attendee.oauth.start.client",
    limit: 30,
    windowSeconds: fifteenMinutes,
    identifierHashes: [client],
  }], configuration);
}

/**
 * The callback does real work — a token exchange with Google and a key fetch —
 * so it is held tighter than the start. There is no per-address rule because
 * the address is not known until the exchange has already happened.
 */
export async function checkAttendeeOAuthCallbackRateLimit(request: Request) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([{
    policy: "attendee.oauth.callback.client",
    limit: 20,
    windowSeconds: fifteenMinutes,
    identifierHashes: [client],
  }], configuration);
}

/**
 * Passkey sign-in (#374) names no account until the credential is checked,
 * so it is limited per client: loosely for asking for a prompt, and as
 * tightly as password sign-in for answering one.
 */
export async function checkAttendeePasskeySignInRateLimit(request: Request, stage: "options" | "verify") {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([{
    policy: stage === "options" ? "attendee.passkey-sign-in.options.client" : "attendee.passkey-sign-in.verify.client",
    limit: stage === "options" ? 30 : 20,
    windowSeconds: fifteenMinutes,
    identifierHashes: [client],
  }], configuration);
}

/**
 * Staff passkey sign-in (#429) names no account until the credential is
 * checked, so — like the attendee version above — it is limited per client:
 * loosely for asking for a prompt, and as tightly as password sign-in for
 * answering one.
 */
export async function checkStaffPasskeySignInRateLimit(request: Request, stage: "options" | "verify") {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([{
    policy: stage === "options" ? "staff.passkey-sign-in.options.client" : "staff.passkey-sign-in.verify.client",
    limit: stage === "options" ? 30 : 20,
    windowSeconds: fifteenMinutes,
    identifierHashes: [client],
  }], configuration);
}

/**
 * Staff passkey management (#429): starting or finishing an add, renaming,
 * and removing. Each add or remove carries a fresh code, passkey answer, or
 * password, so this is a cheap per-account ceiling on how fast those proofs
 * can be tried from a signed-in session, on top of their own lockouts.
 */
export async function checkStaffPasskeyManagementRateLimit(request: Request, userId: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier("staff-passkey-management", userId, configuration);
  return evaluate([
    {
      policy: "staff.passkey-management.client",
      limit: 60,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      policy: "staff.passkey-management.account",
      limit: 20,
      windowSeconds: fifteenMinutes,
      identifierHashes: [account],
    },
  ], configuration);
}

export async function checkAttendeeSignInRateLimit(
  request: Request,
  email: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier(
    "attendee-email",
    email.trim().toLowerCase(),
    configuration,
  );
  return evaluate([
    {
      policy: "attendee.sign-in.client",
      limit: 20,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      policy: "attendee.sign-in.account",
      limit: 10,
      windowSeconds: fifteenMinutes,
      identifierHashes: [account],
    },
    {
      policy: "attendee.sign-in.client-account",
      limit: 5,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client, account],
    },
  ], configuration);
}

/**
 * Day pass orders (#1706), two limits. Every request is an attempt and is charged against a loose budget. The tight
 * budget counts only orders that were actually placed (an order holds passes before anything is paid), so a person who
 * mistypes a form is not locked out, while a source that keeps placing orders is. Staff-set order limits are enforced
 * separately, per buyer email, inside the sale itself.
 */
export const dayPassBudgets = { attempts: 40, placedClient: 8, placedClientEvent: 4, windowSeconds: fifteenMinutes } as const;

function dayPassIdentities(request: Request, eventSlug: string, configuration: RateLimitConfiguration) {
  const { client } = requestIdentities(request, configuration);
  const event = hashRateLimitIdentifier("day-pass-event", eventSlug.trim().toLowerCase(), configuration);
  return { client, event };
}

export async function checkDayPassAttemptRateLimit(request: Request, eventSlug: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = dayPassIdentities(request, eventSlug, configuration);
  return evaluate([{ policy: "public.day-passes.attempts", limit: dayPassBudgets.attempts, windowSeconds: dayPassBudgets.windowSeconds, identifierHashes: [client] }], configuration);
}

function placedRules(request: Request, eventSlug: string, configuration: RateLimitConfiguration) {
  const { client, event } = dayPassIdentities(request, eventSlug, configuration);
  return [
    { policy: "public.day-passes.placed.client", limit: dayPassBudgets.placedClient, windowSeconds: dayPassBudgets.windowSeconds, identifierHashes: [client] },
    { policy: "public.day-passes.placed.client-event", limit: dayPassBudgets.placedClientEvent, windowSeconds: dayPassBudgets.windowSeconds, identifierHashes: [client, event] },
  ];
}

/**
 * Reserves one placed order before the sale runs: the charge and the check are one atomic step per rule, so simultaneous
 * requests cannot all read the same count. `release()` gives the slot back (the order was a replay, was refused, or
 * failed) and never throws. The outcome says whether the slot was granted; a refused request has already been given
 * back, so refusals do not extend the wait.
 */
export async function reserveDayPassPlacedOrder(request: Request, eventSlug: string, now: Date = new Date()) {
  const configuration = getRateLimitConfiguration();
  const rules = placedRules(request, eventSlug, configuration).map((input) => rule(input, configuration));
  // One rule at a time, narrowest last: a request the first limit refuses never touches the second, so counts on the
  // second are not spent by requests that could not have been granted anyway.
  const consumed: RateLimitRule[] = [];
  const decisions: RateLimitOutcome["decisions"] = [];
  let allowed = true;
  try {
    for (const entry of rules) {
      const result = await enforceRateLimitRules([entry], { now });
      consumed.push(entry);
      decisions.push(...result.decisions);
      if (!result.allowed) { allowed = false; break; }
    }
  } catch (error) {
    await giveBack(consumed, now);
    throw error;
  }
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    await giveBack(consumed, now);
  };
  if (!allowed) await release();
  return { outcome: { allowed, decisions } satisfies RateLimitOutcome, release };
}

async function giveBack(rules: readonly RateLimitRule[], now: Date) {
  await Promise.all(rules.map((entry) => refundRateLimitRule(entry, { now }).catch((error) => logError("Unable to give back a day pass order slot", error))));
}

export async function checkPublicRegistrationRateLimit(
  request: Request,
  eventSlug: string,
  formSlug: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const form = hashRateLimitIdentifier(
    "public-event-form",
    `${eventSlug.trim().toLowerCase()}/${formSlug.trim().toLowerCase()}`,
    configuration,
  );
  // About one registration a minute from one address (WR26): an office or a
  // church coordinator entering several people back to back is not stopped,
  // while a script still is.
  return evaluate([
    {
      policy: "public.registration.client",
      limit: 30,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      policy: "public.registration.client-form",
      limit: 15,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client, form],
    },
  ], configuration);
}

export async function checkPublicPromoQuoteRateLimit(
  request: Request,
  eventSlug: string,
  formSlug: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const form = hashRateLimitIdentifier(
    "public-event-form",
    `${eventSlug.trim().toLowerCase()}/${formSlug.trim().toLowerCase()}`,
    configuration,
  );
  return evaluate([
    {
      policy: "public.promo-quote.client",
      limit: 60,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      // Room for one check per registration plus re-checks when the price changes.
      policy: "public.promo-quote.client-form",
      limit: 45,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client, form],
    },
  ], configuration);
}

/**
 * Per-operation budgets for private manage-link requests, per 15 minutes.
 *
 * `pass` is the attendee QR image. It gets its own, larger client budget
 * because it is fetched far more often and from shared addresses: every open
 * of a confirmation or announcement email loads it through the mail
 * provider's image proxy, and at check-in a whole retreat pulls up passes on
 * the same venue Wi-Fi. Under the ordinary read budget, one email blast or
 * one arrival rush could refuse passes to everyone behind that address. The
 * token itself is a long random secret, so the looser client budget does not
 * make guessing one practical; the per-token budgets still cap any one link.
 *
 * #825: phones on cellular reach us through carrier-grade NAT, where
 * unrelated attendees in one lobby share a public address, so the per-client
 * numbers for `read` and `pass` are sized for a crowd (a 500-person retreat
 * opening passes in 15 minutes), while the per-link numbers stay small. The
 * client budget for `update` is untouched.
 */
export const publicManageBudgets = {
  read: { client: 600, token: 120, clientToken: 60 },
  update: { client: 30, token: 20, clientToken: 10 },
  pass: { client: 3000, token: 600, clientToken: 300 },
  // Joining an online session (#86): a whole crowd may press Join at the same minute, often from one campus address.
  join: { client: 3000, token: 600, clientToken: 300 },
  // Adding or removing a file on a private registration (#151): each add can carry up to 10 MB. Sized for a party adding
  // a file or two for each of 20 people in one sitting (#2361); what is kept is capped at 100 MB a registration.
  upload: { client: 120, token: 80, clientToken: 60 },
  // Session sign-ups (#207): one request per person per session time, so a large party choosing several each makes
  // well over a hundred in one sitting.
  sessions: { client: 600, token: 300, clientToken: 250 },
  // Choosing attendee groups (#2444): one request per person per group type, so the same room as sessions.
  groups: { client: 600, token: 300, clientToken: 250 },
} as const;

export async function checkPublicManageRateLimit(
  request: Request,
  token: string,
  operation: keyof typeof publicManageBudgets,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier(
    "registration-manage-token",
    token,
    configuration,
  );
  const budget = publicManageBudgets[operation];
  return evaluate([
    {
      policy: `public.manage.${operation}.client`,
      limit: budget.client,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      policy: `public.manage.${operation}.token`,
      limit: budget.token,
      windowSeconds: fifteenMinutes,
      identifierHashes: [tokenHash],
    },
    {
      policy: `public.manage.${operation}.client-token`,
      limit: budget.clientToken,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client, tokenHash],
    },
  ], configuration);
}

/**
 * Roommate lookups by name and confirmation code (#199) get their own, tighter budget on top of the ordinary update
 * budget: 5 per private link and 10 per client every 15 minutes (and 5 per client and link together), so the form
 * cannot be used to guess confirmation codes.
 */
export async function checkPublicRoommateLookupRateLimit(request: Request, token: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier("registration-manage-token", token, configuration);
  return evaluate([
    { policy: "public.manage.roommate-lookup.client", limit: 10, windowSeconds: fifteenMinutes, identifierHashes: [client] },
    { policy: "public.manage.roommate-lookup.token", limit: 5, windowSeconds: fifteenMinutes, identifierHashes: [tokenHash] },
    { policy: "public.manage.roommate-lookup.client-token", limit: 5, windowSeconds: fifteenMinutes, identifierHashes: [client, tokenHash] },
  ], configuration);
}

/**
 * A registration form submission that asks to room with someone by name and confirmation code (#199) can be used to
 * guess codes, so it gets its own, tighter budget on top of the registration budget: 10 per client and 5 per client
 * and form every 15 minutes.
 */
export async function checkPublicFormRoommateLookupRateLimit(request: Request, eventSlug: string, formSlug: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const form = hashRateLimitIdentifier("public-event-form", `${eventSlug.trim().toLowerCase()}/${formSlug.trim().toLowerCase()}`, configuration);
  return evaluate([
    { policy: "public.registration.roommate-lookup.client", limit: 10, windowSeconds: fifteenMinutes, identifierHashes: [client] },
    { policy: "public.registration.roommate-lookup.client-form", limit: 5, windowSeconds: fifteenMinutes, identifierHashes: [client, form] },
  ], configuration);
}

/** The hashed client identity of a request (never the address itself), for an audit entry about a pattern of misses. */
export function publicRequestClientHash(request: Request) {
  return requestIdentities(request, getRateLimitConfiguration()).client;
}

/**
 * The read-only payment status poll behind Square's return page (#327). It has its own buckets, so
 * a page that polls every few seconds never spends the budget the payment-writing routes share,
 * and a payer waiting on Square cannot be locked out of paying by their own status checks. A page
 * polls about 24 times in its two minutes; the budgets leave room for several pages and reloads.
 */
export const publicPaymentStatusBudgets = { client: 300, clientId: 120 } as const;

export async function checkPublicPaymentStatusRateLimit(
  request: Request,
  statusId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const idHash = hashRateLimitIdentifier(
    "square-return-id",
    statusId,
    configuration,
  );
  return evaluate([
    {
      policy: "public.payment-status.client",
      limit: publicPaymentStatusBudgets.client,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      policy: "public.payment-status.client-id",
      limit: publicPaymentStatusBudgets.clientId,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client, idHash],
    },
  ], configuration);
}

export async function checkPublicPaymentRateLimit(
  request: Request,
  token: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier(
    "registration-manage-token",
    token,
    configuration,
  );
  return evaluate([
    {
      policy: "public.payment.client",
      limit: 10,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      policy: "public.payment.token",
      limit: 6,
      windowSeconds: fifteenMinutes,
      identifierHashes: [tokenHash],
    },
    {
      policy: "public.payment.client-token",
      limit: 5,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client, tokenHash],
    },
  ], configuration);
}

/** Pricing a merchandise cart (#147) charges nothing, so it has its own larger budget, apart from payment attempts. */
export async function checkPublicMerchandiseQuoteRateLimit(
  request: Request,
  token: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier(
    "registration-manage-token",
    token,
    configuration,
  );
  return evaluate([
    {
      policy: "public.merchandise-quote.client",
      limit: 120,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      policy: "public.merchandise-quote.token",
      limit: 60,
      windowSeconds: fifteenMinutes,
      identifierHashes: [tokenHash],
    },
  ], configuration);
}

/**
 * Community posting is authenticated, but an active registration should not
 * make it possible to flood an event's attendee timeline. Posts and replies
 * deliberately have separate, event-scoped attendee buckets: a helpful
 * conversation can have more replies without permitting rapid new threads.
 * Amen taps and poll votes have their own, wider buckets.
 */
export async function checkAttendeeCommunityPostRateLimit(
  request: Request,
  accountId: string,
  eventId: string,
  kind: "post" | "reply" | "edit" | "amen" | "vote",
) {
  const configuration = getRateLimitConfiguration();
  const accountEvent = hashRateLimitIdentifier(
    "attendee-community-account-event",
    `${accountId}\u0000${eventId}`,
    configuration,
  );
  return evaluate([{
    policy: `attendee.community.${kind}.account`,
    limit: kind === "post" ? 6 : kind === "reply" || kind === "edit" ? 12 : 90,
    windowSeconds: fifteenMinutes,
    identifierHashes: [accountEvent],
  }], configuration);
}

/** Club group chat, per account: separate budgets for messages, reactions, reports, searches and other changes. */
export async function checkClubChatRateLimit(request: Request, accountId: string, kind: "message" | "reaction" | "report" | "change" | "search") {
  const configuration = getRateLimitConfiguration();
  const account = hashRateLimitIdentifier("club-chat-account", accountId, configuration);
  return evaluate([{
    policy: `attendee.club-chat.${kind}.account`,
    limit: { message: 60, reaction: 120, report: 10, change: 300, search: 150 }[kind],
    windowSeconds: fifteenMinutes,
    identifierHashes: [account],
  }], configuration);
}

/** Event photo uploads and takedown requests (#314), per account and event. */
export async function checkAttendeeEventPhotoRateLimit(
  request: Request,
  accountId: string,
  eventId: string,
) {
  const configuration = getRateLimitConfiguration();
  const accountEvent = hashRateLimitIdentifier(
    "attendee-event-photo-account-event",
    `${accountId}\u0000${eventId}`,
    configuration,
  );
  return evaluate([{
    policy: "attendee.event-photo.account",
    limit: 40,
    windowSeconds: fifteenMinutes,
    identifierHashes: [accountEvent],
  }], configuration);
}

/**
 * Entering an authenticator code to open club rosters (#356). Tight on the
 * account because a six-digit code is guessable given enough tries.
 */
export async function checkAttendeeRosterUnlockRateLimit(
  request: Request,
  accountId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier(
    "attendee-roster-unlock",
    accountId,
    configuration,
  );
  return evaluate([
    {
      policy: "attendee.roster-unlock.client",
      limit: 20,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      policy: "attendee.roster-unlock.account",
      limit: 5,
      windowSeconds: fifteenMinutes,
      identifierHashes: [account],
    },
  ], configuration);
}

/**
 * Sending the emailed sign-in code (#1410), from the sign-in step and from "Send a new code". Each send
 * retires the previous code, so an unlimited budget would also keep a real owner's code perpetually stale.
 */
export async function checkAttendeeSignInCodeSendRateLimit(
  request: Request,
  accountId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier(
    "attendee-sign-in-code-send",
    accountId,
    configuration,
  );
  return evaluate([
    {
      policy: "attendee.sign-in-code-send.client",
      limit: 20,
      windowSeconds: oneHour,
      identifierHashes: [client],
    },
    {
      policy: "attendee.sign-in-code-send.account",
      limit: 6,
      windowSeconds: oneHour,
      identifierHashes: [account],
    },
  ], configuration);
}

/**
 * Entering the emailed sign-in code (#1410). Each code already stops after five wrong guesses; this caps
 * the guesses across fresh codes, per account and per client, before anything is checked.
 */
export async function checkAttendeeSignInCodeVerifyRateLimit(
  request: Request,
  accountId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier(
    "attendee-sign-in-code-verify",
    accountId,
    configuration,
  );
  return evaluate([
    {
      policy: "attendee.sign-in-code-verify.client",
      limit: 30,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      policy: "attendee.sign-in-code-verify.account",
      limit: 10,
      windowSeconds: fifteenMinutes,
      identifierHashes: [account],
    },
  ], configuration);
}

/**
 * Sending the emailed lost-device recovery code (#221). Charged before anything is read, for an account with
 * or without a method to recover, so the budget itself says nothing about the account. Each send retires the
 * previous code, so an unlimited budget would also keep a real owner's code perpetually stale.
 */
export async function checkAttendeeTwoStepRecoverySendRateLimit(
  request: Request,
  accountId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier(
    "attendee-two-step-recovery-send",
    accountId,
    configuration,
  );
  return evaluate([
    {
      policy: "attendee.two-step-recovery-send.client",
      limit: 20,
      windowSeconds: oneHour,
      identifierHashes: [client],
    },
    {
      policy: "attendee.two-step-recovery-send.account",
      limit: 5,
      windowSeconds: oneHour,
      identifierHashes: [account],
    },
  ], configuration);
}

/**
 * Entering the lost-device recovery code (#221). Each code already stops after five wrong guesses; this caps
 * the guesses across fresh codes, per account and per client, before anything is checked.
 */
export async function checkAttendeeTwoStepRecoveryVerifyRateLimit(
  request: Request,
  accountId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier(
    "attendee-two-step-recovery-verify",
    accountId,
    configuration,
  );
  return evaluate([
    {
      policy: "attendee.two-step-recovery-verify.client",
      limit: 30,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      policy: "attendee.two-step-recovery-verify.account",
      limit: 10,
      windowSeconds: fifteenMinutes,
      identifierHashes: [account],
    },
  ], configuration);
}

/** "Sign out everywhere else" (#221): it only protects the account, so the limit is light and only stops a loop. */
export async function checkAttendeeSignOutOthersRateLimit(
  request: Request,
  accountId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier(
    "attendee-sign-out-others",
    accountId,
    configuration,
  );
  return evaluate([
    {
      policy: "attendee.sign-out-others.client",
      limit: 30,
      windowSeconds: oneHour,
      identifierHashes: [client],
    },
    {
      policy: "attendee.sign-out-others.account",
      limit: 20,
      windowSeconds: oneHour,
      identifierHashes: [account],
    },
  ], configuration);
}

/**
 * Asking for the emailed Security check code (#1480), per source and per address, per hour. Charged the same for a
 * known and an unknown address, so the limit itself says nothing about whether an account exists. Each send retires
 * the previous code, so an unlimited budget would also keep a real owner's code perpetually stale, and a sign-up
 * request sends to any address a stranger types, so the per-address ceiling is also what stops mail-bombing.
 */
export const SECURITY_CHECK_CODE_SEND_BUDGETS = { client: 10, email: 5, windowSeconds: oneHour } as const;

/**
 * An overall ceiling on sign-up codes, whatever the source or address, per hour. A sign-up code goes to any address a
 * stranger types, so a botnet spreading its requests across sources and addresses stays under the two budgets above;
 * this caps the mail it can cause in total. Ordinary sign-up is tiny next to it, and the cost of reaching it is that
 * "Email me a code instead" on the sign-up form waits for the next hour while the contact line stays on screen.
 */
export const SECURITY_CHECK_SIGN_UP_CODE_TOTAL_BUDGET = { limit: 200, windowSeconds: oneHour } as const;

export async function checkSecurityCheckCodeSendRateLimit(request: Request, email: string, action?: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const address = hashRateLimitIdentifier("security-check-code-send", email.trim().toLowerCase(), configuration);
  const perSourceAndAddress = await evaluate([
    {
      policy: "security-check.code-send.client",
      limit: SECURITY_CHECK_CODE_SEND_BUDGETS.client,
      windowSeconds: SECURITY_CHECK_CODE_SEND_BUDGETS.windowSeconds,
      identifierHashes: [client],
    },
    {
      policy: "security-check.code-send.email",
      limit: SECURITY_CHECK_CODE_SEND_BUDGETS.email,
      windowSeconds: SECURITY_CHECK_CODE_SEND_BUDGETS.windowSeconds,
      identifierHashes: [address],
    },
  ], configuration);
  // The total is charged only for a request the other two allowed: every bucket in one evaluation is incremented even
  // when another refuses, so one source hammering the route must not be able to use up the total for everyone.
  if (!perSourceAndAddress.allowed || action !== "attendee-sign-up") return perSourceAndAddress;
  const total = await evaluate([{
    policy: "security-check.code-send.sign-up-total",
    limit: SECURITY_CHECK_SIGN_UP_CODE_TOTAL_BUDGET.limit,
    windowSeconds: SECURITY_CHECK_SIGN_UP_CODE_TOTAL_BUDGET.windowSeconds,
    identifierHashes: [hashRateLimitIdentifier("security-check-code-send-total", action, configuration)],
  }], configuration);
  return mergeRateLimitOutcomes(perSourceAndAddress, total);
}

/**
 * A public form submitted with NO Security check token because a privacy browser blocked it (#1480). The submission
 * is allowed, but only this many times, which is far below the ordinary form budgets because there is no check
 * behind it, only the honeypot. Per hour:
 * - 3 per source address: one family on a blocking browser can send a registration, a recovery email and an
 *   information form, and a bot behind one address cannot do more than that.
 * - 2 per email address typed in the form: a person fixes a typo once; a script cannot flood one registration contact.
 * Both are charged before the submission runs and are not refunded on failure. Raise them only with Caleb's approval.
 */
export const SECURITY_CHECK_FALLBACK_BUDGETS = { client: 3, email: 2, windowSeconds: oneHour } as const;

export async function checkSecurityCheckFallbackRateLimit(request: Request, email?: string | null) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const rules: RuleInput[] = [
    {
      policy: "security-check.fallback.client",
      limit: SECURITY_CHECK_FALLBACK_BUDGETS.client,
      windowSeconds: SECURITY_CHECK_FALLBACK_BUDGETS.windowSeconds,
      identifierHashes: [client],
    },
  ];
  const address = email?.trim().toLowerCase();
  if (address) {
    rules.push({
      policy: "security-check.fallback.email",
      limit: SECURITY_CHECK_FALLBACK_BUDGETS.email,
      windowSeconds: SECURITY_CHECK_FALLBACK_BUDGETS.windowSeconds,
      identifierHashes: [hashRateLimitIdentifier("security-check-fallback", address, configuration)],
    });
  }
  return evaluate(rules, configuration);
}

const oneDay = 24 * 60 * 60;

/**
 * A club member transfer request (#489) is matched against another club's
 * roster, so an unlimited one is a slow way to test names against it, even
 * though every answer reads "request sent". Held per acting director (their
 * attendee account, or a staff user acting as director), per receiving club,
 * and per client.
 */
export async function checkClubTransferRequestRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-transfer-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-transfer-club", organizationId, configuration);
  return evaluate([
    {
      policy: "club-transfer.request.client",
      limit: 20,
      windowSeconds: oneHour,
      identifierHashes: [client],
    },
    {
      policy: "club-transfer.request.actor",
      limit: 10,
      windowSeconds: oneHour,
      identifierHashes: [actor],
    },
    {
      policy: "club-transfer.request.club",
      limit: 30,
      windowSeconds: oneDay,
      identifierHashes: [club],
    },
  ], configuration);
}

/**
 * A club leader adding or removing a staff training record (#1697): per client, per signed-in leader (an attendee
 * account, or a staff user acting as director), and per club. Generous: this is data entry, and the limits only stop
 * scripted hammering.
 */
export async function checkClubStaffTrainingRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-staff-training-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-staff-training-club", organizationId, configuration);
  return evaluate([
    { policy: "club-staff-training.write.client", limit: 120, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-staff-training.write.actor", limit: 120, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-staff-training.write.club", limit: 400, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/**
 * A club leader adding, changing or deleting a club calendar item, or changing its reminder setting (#1700): per client,
 * per signed-in leader (an attendee account, or a staff user acting as director), and per club. Generous: this is data
 * entry, and the limits only stop scripted hammering.
 */
export async function checkClubCalendarRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-calendar-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-calendar-club", organizationId, configuration);
  return evaluate([
    { policy: "club-calendar.write.client", limit: 120, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-calendar.write.actor", limit: 120, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-calendar.write.club", limit: 400, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/** Downloading an emailed private document link (#178): generous for a family on one network, a stop for scripted pulls. */
export async function checkDocumentLinkDownloadRateLimit(request: Request, token: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier("document-link-token", token, configuration);
  return evaluate([
    { policy: "public.document.download.client", limit: 600, windowSeconds: fifteenMinutes, identifierHashes: [client] },
    { policy: "public.document.download.token", limit: 120, windowSeconds: fifteenMinutes, identifierHashes: [tokenHash] },
  ], configuration);
}

/**
 * Fetches of a club's private calendar feed address (#1999). Calendar apps poll on their own and many share a provider's
 * address, so the per-client budget is generous; the per-address budget stops one leaked address being hammered.
 */
export async function checkClubCalendarFeedRateLimit(request: Request, token: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier("club-calendar-feed-token", token, configuration);
  return evaluate([
    { policy: "club-calendar.feed.client", limit: 2000, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-calendar.feed.token", limit: 5000, windowSeconds: oneHour, identifierHashes: [tokenHash] },
  ], configuration);
}

/**
 * A club leader adding, changing or voiding a club ledger line (#1693): per client, per signed-in leader (an attendee account, or a
 * staff user acting as director), and per club. Generous: this is data entry, and the limits only stop scripted hammering.
 */
export async function checkClubLedgerRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-ledger-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-ledger-club", organizationId, configuration);
  return evaluate([
    { policy: "club-ledger.write.client", limit: 120, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-ledger.write.actor", limit: 120, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-ledger.write.club", limit: 400, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/**
 * A club leader copying a club-made form, starting one from a sample, or changing a form's reply-alert addresses (#2099):
 * per client, per signed-in leader (an attendee account), and per club. Generous: it only stops scripted hammering.
 */
export async function checkClubMadeFormWriteRateLimit(request: Request, actorKey: string, organizationId: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-made-form-write-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-made-form-write-club", organizationId, configuration);
  return evaluate([
    { policy: "club-made-form.write.client", limit: 60, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-made-form.write.actor", limit: 60, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-made-form.write.club", limit: 200, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/**
 * A club leader previewing or sending a club message (#1691): per client, per signed-in leader (an attendee account, or a
 * staff user acting as director), and per club. The club's one-message-a-day limit is enforced by the database; these
 * only stop scripted hammering of the preview and the send.
 */
export async function checkClubMessagesRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-messages-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-messages-club", organizationId, configuration);
  return evaluate([
    { policy: "club-messages.write.client", limit: 60, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-messages.write.actor", limit: 60, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-messages.write.club", limit: 200, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/**
 * The conference youth director previewing or sending a message to families (#1685): per client and per signed-in staff
 * user, and for sends a conference-wide daily cap on top of the database's own limit. Previews are looser than sends;
 * these only stop scripted hammering, since every send is a person pressing Send.
 */
export async function checkYouthMessagesRateLimit(
  request: Request,
  actorKey: string,
  kind: "preview" | "send",
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("youth-messages-actor", actorKey, configuration);
  const everyone = hashRateLimitIdentifier("youth-messages-all", "youth-director", configuration);
  if (kind === "preview") {
    return evaluate([
      { policy: "youth-messages.preview.client", limit: 60, windowSeconds: oneHour, identifierHashes: [client] },
      { policy: "youth-messages.preview.actor", limit: 60, windowSeconds: oneHour, identifierHashes: [actor] },
    ], configuration);
  }
  return evaluate([
    { policy: "youth-messages.send.client", limit: 10, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "youth-messages.send.actor", limit: 10, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "youth-messages.send.all", limit: 20, windowSeconds: oneDay, identifierHashes: [everyone] },
  ], configuration);
}

/**
 * Attendee event tools (#87). A whole crowd at one event can share one network address, so the per-client budget is
 * crowd-sized and the tight limit is the one per signed-in account. Taking something back has its own budget, so other
 * activity never uses it up.
 */
const exhibitorBudgets = {
  read: { client: 3000, account: 60 },
  share: { client: 600, account: 30 },
  withdraw: { client: 600, account: 30 },
  followup: { client: 3000, account: 300 },
  export: { client: 200, account: 20 },
} as const;

/** Meeting requests and reports are held tightest. */
const networkingBudgets = {
  request: { client: 600, account: 20 },
  respond: { client: 3000, account: 100 },
  profile: { client: 600, account: 30 },
  withdraw: { client: 600, account: 30 },
  safety: { client: 600, account: 20 },
} as const;

async function checkAttendeeToolRateLimit(
  request: Request,
  accountId: string,
  tool: "exhibitor-leads" | "networking",
  operation: string,
  budget: { client: number; account: number },
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const subjectHash = hashRateLimitIdentifier(`${tool}-subject`, accountId, configuration);
  return evaluate([
    { policy: `${tool}.${operation}.client`, limit: budget.client, windowSeconds: fifteenMinutes, identifierHashes: [client] },
    { policy: `${tool}.${operation}.subject`, limit: budget.account, windowSeconds: fifteenMinutes, identifierHashes: [subjectHash] },
  ], configuration);
}

export async function checkExhibitorRateLimit(request: Request, accountId: string, operation: keyof typeof exhibitorBudgets) {
  return checkAttendeeToolRateLimit(request, accountId, "exhibitor-leads", operation, exhibitorBudgets[operation]);
}

export async function checkNetworkingRateLimit(request: Request, accountId: string, operation: keyof typeof networkingBudgets) {
  return checkAttendeeToolRateLimit(request, accountId, "networking", operation, networkingBudgets[operation]);
}

/**
 * A club leader adding, changing or deleting a fill-in letter or certificate (#1708): per client, per signed-in leader
 * (an attendee account, or a staff user acting as director), and per club. Generous: this is data entry, and the limits
 * only stop scripted hammering.
 */
export async function checkClubLettersRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-letters-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-letters-club", organizationId, configuration);
  return evaluate([
    { policy: "club-letters.write.client", limit: 120, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-letters.write.actor", limit: 120, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-letters.write.club", limit: 400, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/**
 * A club leader adding, changing or deleting a unit, or placing a member in one (#1690): per client, per signed-in leader
 * (an attendee account, or a staff user acting as director), and per club. Generous: this is data entry, and the limits
 * only stop scripted hammering.
 */
export async function checkClubUnitsRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-units-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-units-club", organizationId, configuration);
  return evaluate([
    { policy: "club-units.write.client", limit: 240, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-units.write.actor", limit: 240, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-units.write.club", limit: 800, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/**
 * A club leader adding, changing or deleting a unit scoring item, or saving a meeting's unit scores (#494): per client, per
 * signed-in leader (an attendee account, or a staff user acting as director), and per club. Generous: this is data entry.
 */
export async function checkClubUnitScoringRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-unit-scoring-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-unit-scoring-club", organizationId, configuration);
  return evaluate([
    { policy: "club-unit-scoring.write.client", limit: 240, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-unit-scoring.write.actor", limit: 240, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-unit-scoring.write.club", limit: 800, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/**
 * A club leader adding, changing or deleting an equipment item, lending it or taking it back (#1699): per client, per
 * signed-in leader (an attendee account, or a staff user acting as director), and per club. Generous: this is data entry,
 * and the limits only stop scripted hammering.
 */
export async function checkClubEquipmentRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-equipment-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-equipment-club", organizationId, configuration);
  return evaluate([
    { policy: "club-equipment.write.client", limit: 240, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-equipment.write.actor", limit: 240, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-equipment.write.club", limit: 800, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/**
 * A club leader uploading or deleting a club document (#1708): per client, per signed-in leader (an attendee account, or a
 * staff user acting as director), and per club. Smaller than data entry elsewhere: each upload is up to 10 MB, and the limits
 * only stop scripted hammering.
 */
export async function checkClubDocumentsRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-documents-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-documents-club", organizationId, configuration);
  return evaluate([
    { policy: "club-documents.write.client", limit: 60, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-documents.write.actor", limit: 60, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-documents.write.club", limit: 200, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/**
 * A club leader saving, deleting or practicing a quiz (#1702): per client, per signed-in leader (an attendee account, or a
 * staff user acting as director), and per club. Generous: it is data entry and a practice run scores once at the end, and the
 * limits only stop scripted hammering.
 */
export async function checkClubQuizRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-quiz-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-quiz-club", organizationId, configuration);
  return evaluate([
    { policy: "club-quiz.write.client", limit: 240, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-quiz.write.actor", limit: 240, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-quiz.write.club", limit: 800, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/** A club leader giving or turning off a training course link (#493): per client, per leader and per club. */
export async function checkClubCourseRateLimit(request: Request, accountId: string, organizationId: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-course-actor", accountId, configuration);
  const club = hashRateLimitIdentifier("club-course-club", organizationId, configuration);
  return evaluate([
    { policy: "club-course.write.client", limit: 240, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-course.write.actor", limit: 240, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-course.write.club", limit: 800, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/**
 * The public course link (#493): per client (generous, since a whole staff may share one church Wi-Fi) and per link, so
 * a link can't be hammered or its quiz guessed quickly. Opening lessons and retrying the quiz both count.
 */
export async function checkClubCourseLinkRateLimit(request: Request, token: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier("club-course-link-token", token, configuration);
  return evaluate([
    { policy: "club-course.link.client", limit: 900, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-course.link.token", limit: 150, windowSeconds: oneHour, identifierHashes: [tokenHash] },
  ], configuration);
}

/**
 * The public quiz link (#1702): per client (generous, since a whole unit may share one church Wi-Fi) and per link, so
 * a link can't be hammered.
 */
export async function checkClubQuizLinkRateLimit(request: Request, token: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier("club-quiz-link-token", token, configuration);
  return evaluate([
    { policy: "club-quiz.link.client", limit: 600, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-quiz.link.token", limit: 120, windowSeconds: oneHour, identifierHashes: [tokenHash] },
  ], configuration);
}

/**
 * A club leader starting or ending a card payment connection, or the conference changing one (#2093): per client, per
 * signed-in person and per club. Small on purpose: connecting is rare, and the limits only stop scripted hammering of the
 * payment provider's sign-in.
 */
export async function checkClubPaymentsRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-payments-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-payments-club", organizationId, configuration);
  return evaluate([
    { policy: "club-payments.write.client", limit: 30, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-payments.write.actor", limit: 30, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-payments.write.club", limit: 60, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/**
 * Emailing a club charge's pay link (#2094) mails an address a director typed, so it is held per acting director, per club,
 * per client and, tightest, per recipient address, like a club form link.
 */
export async function checkClubChargeEmailRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
  recipientEmail: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-charge-email-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-charge-email-club", organizationId, configuration);
  const recipient = hashRateLimitIdentifier("club-charge-email-recipient", recipientEmail.trim().toLowerCase(), configuration);
  return evaluate([
    { policy: "club-charge.email.client", limit: 30, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-charge.email.actor", limit: 20, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-charge.email.club", limit: 60, windowSeconds: oneDay, identifierHashes: [club] },
    { policy: "club-charge.email.recipient", limit: 3, windowSeconds: oneHour, identifierHashes: [recipient] },
    { policy: "club-charge.email.club-recipient", limit: 2, windowSeconds: oneHour, identifierHashes: [club, recipient] },
  ], configuration);
}

/**
 * Budgets for a club charge's public pay link (#2094), per 15 minutes. The token is a 256-bit secret, so these only stop
 * scripted guessing and hammering: `read` is opening the page or checking its status, `pay` is sending a card, `paypal-return` is a payer coming back from PayPal.
 */
const clubChargePayBudgets = {
  read: { client: 120, token: 120, clientToken: 60 },
  pay: { client: 20, token: 10, clientToken: 6 },
  // A payer coming back from PayPal (#2102): its own budget, so a few refreshes never use up the pay button's.
  "paypal-return": { client: 30, token: 20, clientToken: 12 },
} as const;

export async function checkClubChargePayRateLimit(
  request: Request,
  token: string,
  operation: keyof typeof clubChargePayBudgets,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier("club-charge-pay-token", token, configuration);
  const budget = clubChargePayBudgets[operation];
  return evaluate([
    { policy: `club-charge.pay.${operation}.client`, limit: budget.client, windowSeconds: fifteenMinutes, identifierHashes: [client] },
    { policy: `club-charge.pay.${operation}.token`, limit: budget.token, windowSeconds: fifteenMinutes, identifierHashes: [tokenHash] },
    { policy: `club-charge.pay.${operation}.client-token`, limit: budget.clientToken, windowSeconds: fifteenMinutes, identifierHashes: [client, tokenHash] },
  ], configuration);
}

/**
 * Per-operation budgets for a club form's private link (#610), per 15
 * minutes. The token is a 256-bit secret, so these exist to stop scripted
 * guessing and hammering, not to slow a parent filling in a form: `read` is
 * opening the page, `submit` is sending the answers.
 */
const clubFormLinkBudgets = {
  read: { client: 60, token: 60, clientToken: 30 },
  submit: { client: 20, token: 10, clientToken: 6 },
} as const;

/**
 * Budgets for a club form's public open application (#1229), per 15 minutes, per client only. The form's key is
 * public, so a form-wide bucket would let one client lock every applicant out; a shared church or school address
 * is the cost of that, and the limits are sized for a few people behind one address.
 */
const clubFormApplicationBudgets = {
  read: { client: 120 },
  submit: { client: 20 },
} as const;

export async function checkClubFormApplicationRateLimit(
  request: Request,
  _templateKey: string,
  operation: keyof typeof clubFormApplicationBudgets,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([
    {
      policy: `club-form.application.${operation}.client`,
      limit: clubFormApplicationBudgets[operation].client,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
  ], configuration);
}

export async function checkClubFormLinkRateLimit(
  request: Request,
  token: string,
  operation: keyof typeof clubFormLinkBudgets,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier("club-form-link-token", token, configuration);
  const budget = clubFormLinkBudgets[operation];
  return evaluate([
    {
      policy: `club-form.link.${operation}.client`,
      limit: budget.client,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      policy: `club-form.link.${operation}.token`,
      limit: budget.token,
      windowSeconds: fifteenMinutes,
      identifierHashes: [tokenHash],
    },
    {
      policy: `club-form.link.${operation}.client-token`,
      limit: budget.clientToken,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client, tokenHash],
    },
  ], configuration);
}

/**
 * Budgets for a church's private constituency session link (#2047), per 15 minutes. `read` is opening the page, `submit` is
 * adding, changing or removing a named delegate. A church's person types a handful of names, so these are generous for one
 * person and tight for a guesser.
 */
const constituencyChurchLinkBudgets = {
  read: { client: 60, token: 60, clientToken: 30 },
  submit: { client: 40, token: 40, clientToken: 30 },
} as const;

export async function checkConstituencyChurchLinkRateLimit(
  request: Request,
  token: string,
  operation: keyof typeof constituencyChurchLinkBudgets,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier("constituency-church-link-token", token, configuration);
  const budget = constituencyChurchLinkBudgets[operation];
  return evaluate([
    {
      policy: `constituency-church.link.${operation}.client`,
      limit: budget.client,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      policy: `constituency-church.link.${operation}.token`,
      limit: budget.token,
      windowSeconds: fifteenMinutes,
      identifierHashes: [tokenHash],
    },
    {
      policy: `constituency-church.link.${operation}.client-token`,
      limit: budget.clientToken,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client, tokenHash],
    },
  ], configuration);
}

/**
 * Sending a club form link (#610) emails an address a director typed, so an
 * unlimited one is a way to mail a stranger repeatedly. Held per acting
 * director, per club, per client, and, tightest, per recipient address.
 */
export async function checkClubFormLinkCreateRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
  recipientEmail: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-form-link-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-form-link-club", organizationId, configuration);
  const recipient = hashRateLimitIdentifier("club-form-link-recipient", recipientEmail.trim().toLowerCase(), configuration);
  return evaluate([
    {
      policy: "club-form.link-create.client",
      limit: 30,
      windowSeconds: oneHour,
      identifierHashes: [client],
    },
    {
      policy: "club-form.link-create.actor",
      limit: 20,
      windowSeconds: oneHour,
      identifierHashes: [actor],
    },
    {
      policy: "club-form.link-create.club",
      limit: 60,
      windowSeconds: oneDay,
      identifierHashes: [club],
    },
    {
      policy: "club-form.link-create.recipient",
      limit: 3,
      windowSeconds: oneHour,
      identifierHashes: [recipient],
    },
    {
      policy: "club-form.link-create.club-recipient",
      limit: 2,
      windowSeconds: oneHour,
      identifierHashes: [club, recipient],
    },
  ], configuration);
}

/** A club's own cap on outing permission slips a day (#1672): a roster-sized allowance, still bounded. */
export const OUTING_SLIPS_PER_CLUB_DAY = 400;

/**
 * Sending an outing permission slip (#1672) to a roster's families is one action, not one per family. This charges the
 * action itself: per client and per acting director an hour, and per club a day. The families are charged separately,
 * by `checkClubFormOutingRecipientRateLimit`.
 */
export async function checkClubFormOutingSendRateLimit(request: Request, actorKey: string, organizationId: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-form-outing-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-form-outing-club", organizationId, configuration);
  return evaluate([
    { policy: "club-form.outing-send.client", limit: 60, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-form.outing-send.actor", limit: 40, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-form.outing-send.club", limit: 100, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

export type ClubFormOutingRecipientLimit = { allowed: true } | { allowed: false; reason: "ADDRESS" | "CLUB_DAY" };

/**
 * One family's address in an outing send (#1672). A family is one address: it is charged once per send, however many
 * children share it (`familySize` children get their links if it passes). The address is held to 3 sends an hour for the
 * same outing, so a resend can't be used to mail a parent over and over, and to 12 an hour in all, across outings. Only an
 * address that passes is charged against the club's daily allowance (one for each child), so a refused address never uses
 * club budget. The addresses are guardians on this club's own roster, which is what makes the bigger allowance safe.
 * Says which limit was hit.
 */
export async function checkClubFormOutingRecipientRateLimit(
  organizationId: string,
  outingId: string,
  recipientEmail: string,
  familySize = 1,
): Promise<ClubFormOutingRecipientLimit> {
  const configuration = getRateLimitConfiguration();
  const club = hashRateLimitIdentifier("club-form-outing-club", organizationId, configuration);
  const outing = hashRateLimitIdentifier("club-form-outing-id", outingId, configuration);
  const recipient = hashRateLimitIdentifier("club-form-link-recipient", recipientEmail.trim().toLowerCase(), configuration);
  const address = await evaluate([
    { policy: "club-form.outing-recipient.address-outing", limit: 3, windowSeconds: oneHour, identifierHashes: [recipient, outing] },
    { policy: "club-form.outing-recipient.address", limit: 12, windowSeconds: oneHour, identifierHashes: [recipient] },
  ], configuration);
  if (!address.allowed) return { allowed: false, reason: "ADDRESS" };
  for (let child = 0; child < Math.max(1, familySize); child += 1) {
    const day = await evaluate([
      { policy: "club-form.outing-recipient.club-day", limit: OUTING_SLIPS_PER_CLUB_DAY, windowSeconds: oneDay, identifierHashes: [club] },
    ], configuration);
    if (!day.allowed) return { allowed: false, reason: "CLUB_DAY" };
  }
  return { allowed: true };
}

/**
 * Feature requests (#741): each one emails the conference office, so an event
 * admin may not send many. A few an hour per account is plenty for a real need.
 */
export async function checkModuleRequestRateLimit(request: Request, userId: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier("staff-module-request", userId, configuration);
  return evaluate([
    {
      policy: "staff.module-request.client",
      limit: 20,
      windowSeconds: oneHour,
      identifierHashes: [client],
    },
    {
      policy: "staff.module-request.account",
      limit: 10,
      windowSeconds: oneHour,
      identifierHashes: [account],
    },
  ], configuration);
}

/**
 * Problem reports from the Forms help popup (#1483): anyone can send one, and each one posts to the IT team's channel, so a
 * source gets a few an hour and one email address gets fewer. The Security check and the stricter no-token limit
 * (`checkSecurityCheckFallbackRateLimit`) sit on top of this.
 */
export const PROBLEM_REPORT_BUDGETS = { client: 6, email: 4, windowSeconds: oneHour } as const;

export async function checkProblemReportRateLimit(request: Request, email?: string | null) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const rules: RuleInput[] = [{
    policy: "support.problem-report.client",
    limit: PROBLEM_REPORT_BUDGETS.client,
    windowSeconds: PROBLEM_REPORT_BUDGETS.windowSeconds,
    identifierHashes: [client],
  }];
  const address = email?.trim().toLowerCase();
  if (address) {
    rules.push({
      policy: "support.problem-report.email",
      limit: PROBLEM_REPORT_BUDGETS.email,
      windowSeconds: PROBLEM_REPORT_BUDGETS.windowSeconds,
      identifierHashes: [hashRateLimitIdentifier("problem-report-email", address, configuration)],
    });
  }
  return evaluate(rules, configuration);
}

/**
 * The emailed copy of a problem report (#1715) goes to whatever address the person typed, so it is held tighter than the
 * report itself: three copies an hour from one source and two a day to one address. Hitting it only skips the copy; the
 * report is still saved.
 */
export const PROBLEM_REPORT_COPY_BUDGETS = {
  client: 3,
  clientWindowSeconds: oneHour,
  email: 2,
  emailWindowSeconds: 24 * oneHour,
  /** Across the whole site, so a spread-out source cannot turn the copy into a mailer: 30 an hour and 200 a day. */
  siteHour: 30,
  siteDay: 200,
} as const;

export async function checkProblemReportCopyRateLimit(request: Request, email: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([
    {
      policy: "support.problem-report-copy.client",
      limit: PROBLEM_REPORT_COPY_BUDGETS.client,
      windowSeconds: PROBLEM_REPORT_COPY_BUDGETS.clientWindowSeconds,
      identifierHashes: [client],
    },
    {
      policy: "support.problem-report-copy.email",
      limit: PROBLEM_REPORT_COPY_BUDGETS.email,
      windowSeconds: PROBLEM_REPORT_COPY_BUDGETS.emailWindowSeconds,
      identifierHashes: [hashRateLimitIdentifier("problem-report-copy-email", email.trim().toLowerCase(), configuration)],
    },
    {
      policy: "support.problem-report-copy.site-hour",
      limit: PROBLEM_REPORT_COPY_BUDGETS.siteHour,
      windowSeconds: oneHour,
      identifierHashes: [hashRateLimitIdentifier("problem-report-copy-site", "global", configuration)],
    },
    {
      policy: "support.problem-report-copy.site-day",
      limit: PROBLEM_REPORT_COPY_BUDGETS.siteDay,
      windowSeconds: 24 * oneHour,
      identifierHashes: [hashRateLimitIdentifier("problem-report-copy-site", "global", configuration)],
    },
  ], configuration);
}

/**
 * The public "Register a new club" form (#817). Submitting writes a row and
 * emails the conference, so it is held tight: six an hour from one address,
 * charged once per submit (the route calls this once, before parsing the
 * body), and only three a day naming the same director email
 * (`checkNewClubApplicationEmailRateLimit`, charged after the body is read).
 */
export async function checkNewClubApplicationSubmitRateLimit(request: Request) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([{
    policy: "club-application.submit.client",
    limit: 6,
    windowSeconds: oneHour,
    identifierHashes: [client],
  }], configuration);
}

export async function checkNewClubApplicationEmailRateLimit(directorEmail: string) {
  const configuration = getRateLimitConfiguration();
  const email = hashRateLimitIdentifier(
    "club-application-director-email",
    directorEmail.trim().toLowerCase(),
    configuration,
  );
  return evaluate([{
    policy: "club-application.submit.email",
    limit: 3,
    windowSeconds: 24 * oneHour,
    identifierHashes: [email],
  }], configuration);
}

/** Opening an invite's private link (#817): the token is a 256-bit secret, so this only stops scripted guessing. */
export async function checkNewClubApplicationLinkRateLimit(request: Request, token: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier("club-application-link-token", token, configuration);
  return evaluate([
    {
      policy: "club-application.link.client",
      limit: 60,
      windowSeconds: fifteenMinutes,
      identifierHashes: [client],
    },
    {
      policy: "club-application.link.token",
      limit: 60,
      windowSeconds: fifteenMinutes,
      identifierHashes: [tokenHash],
    },
  ], configuration);
}

/**
 * A visiting director's request (#835). Submitting writes a row staff must review, so it is held tight like the public
 * new club form: six an hour from one address and six an hour for one signed-in account, charged once per submit.
 */
export async function checkVisitingClubSubmitRateLimit(request: Request, accountId: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([
    { policy: "visiting-club.submit.client", limit: 6, windowSeconds: oneHour, identifierHashes: [client] },
    {
      policy: "visiting-club.submit.account",
      limit: 6,
      windowSeconds: oneHour,
      identifierHashes: [hashRateLimitIdentifier("visiting-club-account", accountId, configuration)],
    },
  ], configuration);
}

/** Opening a visiting club private link (#835): the token is a 256-bit secret, so this only stops scripted guessing. */
export async function checkVisitingClubLinkRateLimit(request: Request, token: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier("visiting-club-link-token", token, configuration);
  return evaluate([
    { policy: "visiting-club.link.client", limit: 60, windowSeconds: fifteenMinutes, identifierHashes: [client] },
    { policy: "visiting-club.link.token", limit: 60, windowSeconds: fifteenMinutes, identifierHashes: [tokenHash] },
  ], configuration);
}

/**
 * A request through an event's shared visiting club link (#2292). Many directors use one link, some from one network,
 * so the tight limit is per account and the per-client one leaves room for a rush.
 */
export async function checkVisitingClubSharedSubmitRateLimit(request: Request, accountId: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([
    { policy: "visiting-club.shared-submit.client", limit: 120, windowSeconds: oneHour, identifierHashes: [client] },
    {
      policy: "visiting-club.shared-submit.account",
      limit: 10,
      windowSeconds: oneHour,
      identifierHashes: [hashRateLimitIdentifier("visiting-club-account", accountId, configuration)],
    },
  ], configuration);
}

/** Opening the shared link (#2292). No per-link limit: every director opens the same one. */
export async function checkVisitingClubSharedLinkRateLimit(request: Request, accountId: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([
    { policy: "visiting-club.shared-link.client", limit: 600, windowSeconds: fifteenMinutes, identifierHashes: [client] },
    {
      policy: "visiting-club.shared-link.account",
      limit: 60,
      windowSeconds: fifteenMinutes,
      identifierHashes: [hashRateLimitIdentifier("visiting-club-account", accountId, configuration)],
    },
  ], configuration);
}

/** An administrator's "Send verification email": a few per account per hour, and a ceiling per administrator. */
export async function checkAdminVerificationEmailRateLimit(actorUserId: string, accountId: string) {
  const configuration = getRateLimitConfiguration();
  const actor = hashRateLimitIdentifier("admin-verification-actor", actorUserId, configuration);
  const account = hashRateLimitIdentifier("admin-verification-account", accountId, configuration);
  return evaluate([
    { policy: "admin.verification-email.actor", limit: 30, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "admin.verification-email.account", limit: 3, windowSeconds: oneHour, identifierHashes: [account] },
  ], configuration);
}

/** Verifying an address with the emailed code and no pending cookie: per source and per address. */
export async function checkAttendeeVerifyByAddressRateLimit(request: Request, email: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier("attendee-email", email.trim().toLowerCase(), configuration);
  return evaluate([
    { policy: "attendee.verify-by-address.account", limit: 10, windowSeconds: fifteenMinutes, identifierHashes: [account] },
    { policy: "attendee.verify-by-address.client-account", limit: 5, windowSeconds: fifteenMinutes, identifierHashes: [client, account] },
  ], configuration);
}

/**
 * A public information form's fill page and submit route (#1150), per 15 minutes. `read` is opening the page,
 * `submit` is sending answers. A venue or church Wi-Fi shares one client address across many phones, so the client
 * budgets are generous. There is deliberately no form-wide bucket: one visitor must never be able to lock everyone
 * else out of a form. The client budget is charged first (before a body is read); the client+form pair after.
 */
const informationFormBudgets = {
  read: { client: 300, clientForm: 300 },
  submit: { client: 120, clientForm: 60 },
} as const;

export async function checkInformationFormClientRateLimit(request: Request, operation: keyof typeof informationFormBudgets) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([
    { policy: `information-form.${operation}.client`, limit: informationFormBudgets[operation].client, windowSeconds: fifteenMinutes, identifierHashes: [client] },
  ], configuration);
}

export async function checkInformationFormRateLimit(request: Request, formKey: string, operation: keyof typeof informationFormBudgets) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const form = hashRateLimitIdentifier("information-form", formKey, configuration);
  return evaluate([
    { policy: `information-form.${operation}.client-form`, limit: informationFormBudgets[operation].clientForm, windowSeconds: fifteenMinutes, identifierHashes: [client, form] },
  ], configuration);
}

/**
 * Code lookups at a staff check-in station (#892), counted per station so one busy venue Wi-Fi address with
 * several stations never shares a budget. A scanner types one code per arrival, so a minute's worth is generous
 * for a line and still stops a script from walking confirmation codes.
 */
export async function checkCheckInStationLookupRateLimit(stationId: string, limitPerMinute = 60) {
  const configuration = getRateLimitConfiguration();
  const station = hashRateLimitIdentifier("check-in-station", stationId, configuration);
  return evaluate([{
    policy: "check-in-station.lookup",
    limit: limitPerMinute,
    windowSeconds: 60,
    identifierHashes: [station],
  }], configuration);
}

/**
 * The System report's email tester (#1383): each press sends one real email, so a system administrator gets three an
 * hour. Charged per account, keyed by the user id (hashed, like the other staff budgets).
 */
export const systemEmailTestBudget = { limit: 3, windowSeconds: oneHour } as const;

export async function checkSystemEmailTestRateLimit(userId: string) {
  const configuration = getRateLimitConfiguration();
  const account = hashRateLimitIdentifier("system-report-email-test", userId, configuration);
  return evaluate([{
    policy: "system-report.email-test.account",
    limit: systemEmailTestBudget.limit,
    windowSeconds: systemEmailTestBudget.windowSeconds,
    identifierHashes: [account],
  }], configuration);
}

/** The System report's Square tester (#1383): a handful of runs an hour per system administrator. */
export const systemSquareTestBudget = { limit: 5, windowSeconds: oneHour } as const;

export async function checkSystemSquareTestRateLimit(userId: string) {
  const configuration = getRateLimitConfiguration();
  const account = hashRateLimitIdentifier("system-report-square-test", userId, configuration);
  return evaluate([{
    policy: "system-report.square-test.account",
    limit: systemSquareTestBudget.limit,
    windowSeconds: systemSquareTestBudget.windowSeconds,
    identifierHashes: [account],
  }], configuration);
}

/** The System report's "Clear Cloudflare cache" action (#1429): three clears an hour per system administrator. */
export const systemCloudflarePurgeBudget = { limit: 3, windowSeconds: oneHour } as const;

export async function checkSystemCloudflarePurgeRateLimit(userId: string) {
  const configuration = getRateLimitConfiguration();
  const account = hashRateLimitIdentifier("system-report-cloudflare-purge", userId, configuration);
  const site = hashRateLimitIdentifier("system-report-cloudflare-purge", "global", configuration);
  // Both must allow: three an hour per administrator, and three an hour across all administrators.
  return evaluate([
    { policy: "system-report.cloudflare-purge.account", limit: systemCloudflarePurgeBudget.limit, windowSeconds: systemCloudflarePurgeBudget.windowSeconds, identifierHashes: [account] },
    { policy: "system-report.cloudflare-purge.site", limit: systemCloudflarePurgeBudget.limit, windowSeconds: systemCloudflarePurgeBudget.windowSeconds, identifierHashes: [site] },
  ], configuration);
}

/** The staff header search (#1837): one account's requests per minute, a ceiling above any typing speed (the box is debounced). */
export async function checkStaffSearchRateLimit(userId: string, limit: number) {
  const configuration = getRateLimitConfiguration();
  const account = hashRateLimitIdentifier("staff-search", userId, configuration);
  return evaluate([
    {
      policy: "staff.search.account",
      limit,
      windowSeconds: 60,
      identifierHashes: [account],
    },
  ], configuration);
}

/** The club portal search (#1854): one account's (or one staff act-as's) requests per minute. `key` is already prefixed with who it names. */
export async function checkClubSearchRateLimit(key: string, limit: number) {
  const configuration = getRateLimitConfiguration();
  const who = hashRateLimitIdentifier("club-search", key, configuration);
  return evaluate([
    {
      policy: "club.search.account",
      limit,
      windowSeconds: 60,
      identifierHashes: [who],
    },
  ], configuration);
}

/**
 * Master Guide tracking writes (#1698): adding, changing, removing and approving candidates. Generous for a director
 * working through a list, per client and per actor, and per club (an Area Coordinator's approvals count against the
 * candidate's club's key the caller passes, or the coordinator's own).
 */
export async function checkMasterGuideWriteRateLimit(request: Request, actorKey: string, scopeKey: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("master-guide-actor", actorKey, configuration);
  const scope = hashRateLimitIdentifier("master-guide-scope", scopeKey, configuration);
  return evaluate([
    { policy: "master-guide.write.client", limit: 120, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "master-guide.write.actor", limit: 60, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "master-guide.write.scope", limit: 200, windowSeconds: oneDay, identifierHashes: [scope] },
  ], configuration);
}

/**
 * Master Guide checklist writes (#1698). Counted apart from the candidate list, and higher: entering a paper card is one
 * write for each of several dozen lines.
 */
export async function checkMasterGuideChecklistRateLimit(request: Request, actorKey: string, scopeKey: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("master-guide-checklist-actor", actorKey, configuration);
  const scope = hashRateLimitIdentifier("master-guide-checklist-scope", scopeKey, configuration);
  return evaluate([
    { policy: "master-guide.checklist.client", limit: 600, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "master-guide.checklist.actor", limit: 400, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "master-guide.checklist.scope", limit: 1500, windowSeconds: oneDay, identifierHashes: [scope] },
  ], configuration);
}

/** The Area Coordinator search (#1854): one account's (or one staff act-as's) requests per minute, counted apart from the club portal search. */
export async function checkAreaSearchRateLimit(key: string, limit: number) {
  const configuration = getRateLimitConfiguration();
  const who = hashRateLimitIdentifier("area-search", key, configuration);
  return evaluate([
    {
      policy: "area.search.account",
      limit,
      windowSeconds: 60,
      identifierHashes: [who],
    },
  ], configuration);
}

/**
 * Giving or removing a helper's access to a club-made form (#2099): per client and per acting director an hour, and per
 * club a day. Giving access is rare, so the limits are low.
 */
export async function checkClubMadeFormHelpRateLimit(request: Request, actorKey: string, organizationId: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-made-form-help-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-made-form-help-club", organizationId, configuration);
  return evaluate([
    { policy: "club-made-form.help.client", limit: 30, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-made-form.help.actor", limit: 20, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-made-form.help.club", limit: 60, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}

/** A CSV download of a club-made form's answers (#2099), by the club or a helper: per client and per person an hour, and per form a day. */
export async function checkClubMadeFormCsvRateLimit(request: Request, actorKey: string, formId: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-made-form-csv-actor", actorKey, configuration);
  const form = hashRateLimitIdentifier("club-made-form-csv-form", formId, configuration);
  return evaluate([
    { policy: "club-made-form.csv.client", limit: 60, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-made-form.csv.actor", limit: 30, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-made-form.csv.form", limit: 100, windowSeconds: oneDay, identifierHashes: [form] },
  ], configuration);
}

/** A parent sign-up link (#485): guessing the registration key is bounded by the per-link budget. */
export const parentSignupBudgets = {
  read: { client: 120, token: 600, clientToken: 60 },
  submit: { client: 20, token: 60, clientToken: 12 },
} as const;

export async function checkParentSignupRateLimit(
  request: Request,
  token: string,
  operation: keyof typeof parentSignupBudgets,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier("parent-signup-token", token, configuration);
  const budget = parentSignupBudgets[operation];
  return evaluate([
    { policy: `parent-signup.${operation}.client`, limit: budget.client, windowSeconds: fifteenMinutes, identifierHashes: [client] },
    { policy: `parent-signup.${operation}.token`, limit: budget.token, windowSeconds: fifteenMinutes, identifierHashes: [tokenHash] },
    { policy: `parent-signup.${operation}.client-token`, limit: budget.clientToken, windowSeconds: fifteenMinutes, identifierHashes: [client, tokenHash] },
  ], configuration);
}

/** Requests one outside API key may make (#124). */
export const externalApiKeyBudget = { limit: 120, windowSeconds: 60 } as const;

export async function checkExternalApiKeyRateLimit(apiKeyId: string) {
  const configuration = getRateLimitConfiguration();
  const key = hashRateLimitIdentifier("external-api-key", apiKeyId, configuration);
  return evaluate([{
    policy: "external-api.key",
    ...externalApiKeyBudget,
    identifierHashes: [key],
  }], configuration);
}

/**
 * How often a refused API request is written to the audit log: per key and reason, with every unrecognised key counted
 * together, so the number of buckets and entries stays small whatever is sent.
 */
export async function checkExternalApiFailureRecordRateLimit(apiKeyId: string | null, reason: string) {
  const configuration = getRateLimitConfiguration();
  const subject = hashRateLimitIdentifier("external-api-failure", `${apiKeyId ?? "unknown"}:${reason}`, configuration);
  return evaluate([{
    policy: "external-api.failure-record",
    limit: 3,
    windowSeconds: fifteenMinutes,
    identifierHashes: [subject],
  }], configuration);
}

/**
 * How often a successful API read (once per key, event and resource) or a refused API check-in (a few per key) is
 * written to the audit log (#238).
 */
export async function checkExternalApiAccessRecordRateLimit(apiKeyId: string, subject: string, limit: number) {
  const configuration = getRateLimitConfiguration();
  const hashed = hashRateLimitIdentifier("external-api-access", `${apiKeyId}:${subject}`, configuration);
  return evaluate([{
    policy: "external-api.access-record",
    limit,
    windowSeconds: fifteenMinutes,
    identifierHashes: [hashed],
  }], configuration);
}

/**
 * Failed API authentications from one address (#238), found the same way as for other public routes. Only failures are
 * counted, so a good key is never held back by someone else's bad ones.
 */
export async function checkExternalApiFailedAuthRateLimit(request: Request) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  return evaluate([{
    policy: "external-api.failed-auth.client",
    limit: 30,
    windowSeconds: fifteenMinutes,
    identifierHashes: [client],
  }], configuration);
}

/** A parent's youth-account link, per 15 minutes. */
export async function checkYouthApprovalRateLimit(request: Request, token: string, operation: "read" | "decide") {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const tokenHash = hashRateLimitIdentifier("youth-approval-token", token, configuration);
  const limit = operation === "read" ? 60 : 10;
  return evaluate([
    { policy: `youth-approval.${operation}.client`, limit: limit * 2, windowSeconds: fifteenMinutes, identifierHashes: [client] },
    { policy: `youth-approval.${operation}.token`, limit, windowSeconds: fifteenMinutes, identifierHashes: [tokenHash] },
  ], configuration);
}

/** A youth asking their parent again: a few an hour per account. */
export async function checkYouthResendRateLimit(request: Request, accountId: string) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const account = hashRateLimitIdentifier("youth-account", accountId, configuration);
  return evaluate([
    { policy: "youth-approval.resend.client", limit: 10, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "youth-approval.resend.account", limit: 3, windowSeconds: oneHour, identifierHashes: [account] },
    { policy: "youth-approval.resend.account-day", limit: 6, windowSeconds: oneDay, identifierHashes: [account] },
  ], configuration);
}

/** Approval emails to one parent mailbox in a day, whoever asks. The caller passes the canonical address. */
export async function checkYouthParentEmailRateLimit(recipient: string) {
  const configuration = getRateLimitConfiguration();
  const mailbox = hashRateLimitIdentifier("youth-parent-mailbox", recipient, configuration);
  return evaluate([
    { policy: "youth-approval.email.recipient", limit: 5, windowSeconds: oneDay, identifierHashes: [mailbox] },
  ], configuration);
}

/** Uploading and opening files on conference club forms (#2361). */
export async function checkClubFormFileRateLimit(
  request: Request,
  actorKey: string,
  organizationId: string,
) {
  const configuration = getRateLimitConfiguration();
  const { client } = requestIdentities(request, configuration);
  const actor = hashRateLimitIdentifier("club-form-file-actor", actorKey, configuration);
  const club = hashRateLimitIdentifier("club-form-file-club", organizationId, configuration);
  return evaluate([
    { policy: "club-form.file.client", limit: 60, windowSeconds: oneHour, identifierHashes: [client] },
    { policy: "club-form.file.actor", limit: 60, windowSeconds: oneHour, identifierHashes: [actor] },
    { policy: "club-form.file.club", limit: 200, windowSeconds: oneDay, identifierHashes: [club] },
  ], configuration);
}
