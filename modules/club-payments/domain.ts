/**
 * Club card payments, part 1 (#2093), pure. A club's director connects the local church's own payment account; the
 * conference approves each connection. This part only records the connection: nothing is charged and nothing is refunded
 * here (checkout is #2094, refunds #2095). The record is provider-neutral: Square, Stripe (#2096) and PayPal (#2102) are built.
 *
 * Nothing in this file touches a token. The conference sees a connection's business name, provider and status, never
 * totals and never credentials.
 */

export const CLUB_PAYMENT_PROVIDERS = ["SQUARE", "STRIPE", "PAYPAL"] as const;
export type ClubPaymentProviderKey = (typeof CLUB_PAYMENT_PROVIDERS)[number];

/** The providers a church can connect today. */
export const BUILT_CLUB_PAYMENT_PROVIDERS: readonly ClubPaymentProviderKey[] = ["SQUARE", "STRIPE", "PAYPAL"];

export const clubPaymentProviderLabels: Record<ClubPaymentProviderKey, string> = {
  SQUARE: "Square",
  STRIPE: "Stripe",
  PAYPAL: "PayPal",
};

export const CLUB_PAYMENT_STATUSES = ["PENDING_APPROVAL", "APPROVED", "PAUSED", "DISCONNECTED"] as const;
export type ClubPaymentStatus = (typeof CLUB_PAYMENT_STATUSES)[number];

export const clubPaymentStatusLabels: Record<ClubPaymentStatus, string> = {
  PENDING_APPROVAL: "Pending approval",
  APPROVED: "Active",
  PAUSED: "Inactive",
  DISCONNECTED: "Cancelled",
};

/** The shared status chip colour for each status (B12 words, `.status-chip`). */
export const clubPaymentStatusTones: Record<ClubPaymentStatus, "gold" | "green" | "neutral" | "coral"> = {
  PENDING_APPROVAL: "gold",
  APPROVED: "green",
  PAUSED: "neutral",
  DISCONNECTED: "coral",
};

/** The feature key switched on in Club settings. */
export const CARD_PAYMENTS_FEATURE_KEY = "card-payments";

/** What the conference can do to a connection. */
export const CLUB_PAYMENT_STAFF_ACTIONS = ["approve", "pause", "resume", "disconnect"] as const;
export type ClubPaymentStaffAction = (typeof CLUB_PAYMENT_STAFF_ACTIONS)[number];

/** The status each action starts from, and the status it ends in. Anything else is refused. */
export const clubPaymentTransitions: Record<ClubPaymentStaffAction, { from: readonly ClubPaymentStatus[]; to: ClubPaymentStatus }> = {
  approve: { from: ["PENDING_APPROVAL"], to: "APPROVED" },
  pause: { from: ["APPROVED"], to: "PAUSED" },
  resume: { from: ["PAUSED"], to: "APPROVED" },
  disconnect: { from: ["PENDING_APPROVAL", "APPROVED", "PAUSED"], to: "DISCONNECTED" },
};

export function canTransition(action: ClubPaymentStaffAction, status: ClubPaymentStatus): boolean {
  return clubPaymentTransitions[action].from.includes(status);
}

/** A connection takes card payments only when it is approved and the club still has the feature on. Pause and disconnect end it at once. */
export function takesCardPayments(status: ClubPaymentStatus, featureOn: boolean): boolean {
  return featureOn && status === "APPROVED";
}

/** The club's own view of where things stand, for the status card. */
export type ClubPaymentCardState = "NOT_CONNECTED" | "WAITING" | "APPROVED" | "PAUSED";

export function cardStateFor(status: ClubPaymentStatus | null): ClubPaymentCardState {
  switch (status) {
    case "PENDING_APPROVAL": return "WAITING";
    case "APPROVED": return "APPROVED";
    case "PAUSED": return "PAUSED";
    default: return "NOT_CONNECTED";
  }
}

/** "Square, Stripe or PayPal": only the companies a church can actually connect today. */
const builtProviderNames = BUILT_CLUB_PAYMENT_PROVIDERS.map((key) => clubPaymentProviderLabels[key]);
const builtProviderChoice = `${builtProviderNames.slice(0, -1).join(", ")} or ${builtProviderNames[builtProviderNames.length - 1]}`;

/** "Connect Square, Stripe or PayPal", for the words that tell a church what to do. */
export const connectProviderChoice = builtProviderChoice;

export const clubPaymentsEmptyStaffCopy = `No club has connected a payment account yet. A club director turns on Card payments in Club settings, then connects the church's ${builtProviderChoice} account.`;

export const cardStateCopy: Record<ClubPaymentCardState, { heading: string; body: string }> = {
  NOT_CONNECTED: {
    heading: "Not connected",
    body: `Connect your church's ${builtProviderChoice} account so your club can take payments later. The money goes straight into your church's account, and your church treasurer should sign off first. Nothing is charged by connecting.`,
  },
  WAITING: {
    heading: "Waiting for conference approval",
    body: "Your church's payment account is connected. The conference has to approve it before your club can take card payments. Nothing is charged yet.",
  },
  APPROVED: {
    heading: "Approved",
    body: "The conference approved this connection. Card payments for your club will use this account once they are switched on for your items. Nothing is charged yet.",
  },
  PAUSED: {
    heading: "Paused by the conference",
    body: "The conference paused this connection, so your club cannot take card payments right now. Ask the conference office if you are not sure why.",
  },
};

/**
 * The Square permissions the app asks for: take and read payments (refunds are read through payments), and the business
 * name. Checkout (#2094) may need more, such as orders; asking for more later means each church reconnects to allow it.
 */
export const SQUARE_OAUTH_SCOPES = ["PAYMENTS_WRITE", "PAYMENTS_READ", "MERCHANT_PROFILE_READ"] as const;

/** A connect click is good for ten minutes, once. PayPal's sign-up can include making an account and confirming an email, so it is good for an hour. */
export const OAUTH_STATE_MINUTES = 10;
export const PAYPAL_OAUTH_STATE_MINUTES = 60;

export function oauthStateMinutes(provider: ClubPaymentProviderKey): number {
  return provider === "PAYPAL" ? PAYPAL_OAUTH_STATE_MINUTES : OAUTH_STATE_MINUTES;
}

/** Tokens are renewed once they have less than this left (Square's access tokens last 30 days). */
export const TOKEN_RENEW_BEFORE_DAYS = 7;

export function tokenNeedsRenewal(expiresAt: Date | null, now: Date): boolean {
  if (!expiresAt) return false;
  return expiresAt.getTime() - now.getTime() < TOKEN_RENEW_BEFORE_DAYS * 86_400_000;
}

/** PayPal has no way for this site to end a church's permission, so the church removes it in its own PayPal account. */
export const PAYPAL_REMOVE_APP_STEP = "Disconnected here, so no PayPal payments can be taken. This site cannot end the permission it was given in PayPal. To finish, the church signs in to its PayPal account and removes the app under Account settings, Data sharing.";

/** The plain reasons a connect attempt can end without a connection, as the page's `?result=` word and its message. */
export const CONNECT_RESULTS = ["connected", "denied", "failed", "expired", "not-configured", "email-unconfirmed", "permission-missing", "paypal-disconnected"] as const;
export type ConnectResult = (typeof CONNECT_RESULTS)[number];

export const connectResultCopy: Record<ConnectResult, { tone: "success" | "error"; message: string }> = {
  connected: { tone: "success", message: "Connected. The conference now needs to approve it before your club can take card payments." },
  denied: { tone: "error", message: "The sign-in was cancelled, so nothing was connected. You can try again." },
  failed: { tone: "error", message: "The payment company could not finish connecting. Nothing was connected. Try again, and tell the conference office if it keeps happening." },
  expired: { tone: "error", message: "That connect link has expired or was already used. Start again from the Connect button for your payment company." },
  "paypal-disconnected": { tone: "success", message: PAYPAL_REMOVE_APP_STEP },
  "permission-missing": { tone: "error", message: "PayPal did not give this site permission to take payments and refunds. Connect again and allow both." },
  "email-unconfirmed": { tone: "error", message: "The PayPal account's email address is not confirmed yet. Nothing was connected. Confirm the email in PayPal, then connect again." },
  "not-configured": { tone: "error", message: "Card payment connections are not set up on this site yet. Ask the conference office." },
};

export function isConnectResult(value: unknown): value is ConnectResult {
  return typeof value === "string" && (CONNECT_RESULTS as readonly string[]).includes(value);
}

/** A business name from a provider is shown on the staff page, so it is trimmed and kept short. Never carries more than text. */
export function cleanBusinessName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  return cleaned || null;
}
