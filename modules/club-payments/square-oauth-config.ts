import { getSquareConfiguration, type SquareEnvironment } from "@/modules/payments/square-config-domain";

/**
 * The Square OAuth app settings for club card payments (#2093), pure. Square stays in sandbox unless production is
 * selected and separately unlocked, exactly as the conference's own Square settings decide (`getSquareConfiguration`).
 * The application secret never leaves the server: nothing here is returned to a page.
 */
export type SquareOAuthConfiguration = {
  configured: boolean;
  environment: SquareEnvironment;
  apiUrl: string;
  apiVersion: string;
  applicationId: string;
  applicationSecret: string;
  redirectUri: string;
};

type Source = Record<string, string | undefined>;

const CALLBACK_PATH = "/api/club-payments/square/callback";

/** Configuration problems that mean Square must not be used at all, whatever the OAuth app settings say. */
const BLOCKING_ISSUES = new Set(["INVALID_ENVIRONMENT", "PRODUCTION_DISABLED", "INVALID_API_URL"]);

export function getSquareOAuthConfiguration(source: Source = process.env): SquareOAuthConfiguration {
  const square = getSquareConfiguration(source);
  const applicationId = source.SQUARE_OAUTH_APPLICATION_ID?.trim() ?? "";
  const applicationSecret = source.SQUARE_OAUTH_APPLICATION_SECRET?.trim() ?? "";
  const matchesEnvironment = !applicationId
    || (square.environment === "sandbox" ? applicationId.startsWith("sandbox-") : !applicationId.startsWith("sandbox-"));
  let redirectUri = "";
  try {
    redirectUri = new URL(CALLBACK_PATH, source.APP_BASE_URL?.trim() || "http://localhost:3000").toString();
  } catch {
    redirectUri = "";
  }
  const environmentSafe = !(square.issue && BLOCKING_ISSUES.has(square.issue));
  // Club connections have their own production switch, on top of the conference's: both must be on.
  const productionAllowed = square.environment !== "production" || source.SQUARE_OAUTH_ENABLE_PRODUCTION?.trim() === "true";
  return {
    configured: environmentSafe && productionAllowed && matchesEnvironment && Boolean(applicationId && applicationSecret && redirectUri),
    environment: square.environment,
    apiUrl: square.apiUrl,
    apiVersion: square.apiVersion,
    applicationId,
    applicationSecret,
    redirectUri,
  };
}
