import type { ClubPaymentProviderKey } from "@/modules/club-payments/domain";

/**
 * What a payment company has to offer for a club connection (#2093). Square, Stripe (#2096) and PayPal
 * (#2102) each implement the same few calls, so the connection record, the approval steps and the staff page do not
 * change. Everything a provider returns that is a secret is a token string handed straight to the sealed store; an error
 * here never carries what the provider sent back.
 */
export type ProviderTokens = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
};

export type ProviderConnection = ProviderTokens & {
  accountId: string;
  locationId: string | null;
  businessName: string | null;
  /** Square (#2366): whether the permissions for saving a card were granted. */
  autopayScopes?: boolean;
};

export class ClubPaymentProviderError extends Error {
  constructor(public readonly code: "NOT_CONFIGURED" | "REJECTED" | "UNAVAILABLE", message: string, public readonly reason?: "EMAIL_UNCONFIRMED" | "PERMISSION_MISSING") {
    super(message);
    this.name = "ClubPaymentProviderError";
  }
}

export interface ClubPaymentProviderAdapter {
  readonly provider: ClubPaymentProviderKey;
  /** Whether the server has what it needs to start a connection (the conference's developer app settings). */
  isConfigured(): boolean;
  /** The provider's own sign-in address for this state. PayPal asks its partner service for it, so it may be a promise. */
  authorizeUrl(state: string): string | Promise<string>;
  /**
   * Turns the one-time code from the redirect into tokens, and reads the business name and location. `context.state` is the
   * connect state this site issued: PayPal looks the church's account up by it rather than trusting what the browser sent back.
   */
  completeConnection(code: string, context?: { state: string }): Promise<ProviderConnection>;
  /** Swaps the refresh token for fresh tokens. */
  renew(refreshToken: string): Promise<ProviderTokens>;
  /**
   * Tells the provider to stop honoring the access. `onlyThisToken` ends just this one token and leaves the account's
   * other connections to the app alone (used when another club shares the same account). Never throws: a failure is
   * reported as FAILED. `accountId` is the stored provider account, for a provider whose access is tied to the account rather than a token.
   */
  revoke(accessToken: string, options?: { onlyThisToken?: boolean; accountId?: string | null }): Promise<"REVOKED" | "FAILED">;
}
