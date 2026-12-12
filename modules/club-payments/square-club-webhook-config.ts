/**
 * The signed-webhook settings for club card payments (#2094), pure. Club payments land in each church's own Square
 * account, so Square sends their events to the conference's OAuth developer app's own notification address, signed with that
 * app's own key (`SQUARE_OAUTH_WEBHOOK_SIGNATURE_KEY`), separate from the key for the conference's account. The key never
 * leaves the server.
 */
type Source = Record<string, string | undefined>;

const WEBHOOK_PATH = "/api/webhooks/square-club";

export type SquareClubWebhookConfiguration = {
  configured: boolean;
  signatureKey: string;
  notificationUrl: string;
};

export function getSquareClubWebhookConfiguration(source: Source = process.env): SquareClubWebhookConfiguration {
  const signatureKey = source.SQUARE_OAUTH_WEBHOOK_SIGNATURE_KEY?.trim() ?? "";
  let notificationUrl = source.SQUARE_OAUTH_WEBHOOK_NOTIFICATION_URL?.trim() ?? "";
  if (!notificationUrl) {
    try {
      notificationUrl = new URL(WEBHOOK_PATH, source.APP_BASE_URL?.trim() || "http://localhost:3000").toString();
    } catch {
      notificationUrl = "";
    }
  }
  return { configured: Boolean(signatureKey && notificationUrl), signatureKey, notificationUrl };
}
