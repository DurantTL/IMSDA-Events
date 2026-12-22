import { z } from "zod";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import {
  getWalletSettingsView,
  removeWalletProvider,
  saveAppleCertificate,
  saveGoogleAccount,
  startAppleCertificateRequest,
  WalletSettingsError,
} from "@/modules/wallet/settings";

/** Apple and Google Wallet accounts (#267): system administrators only, checked on every call. Keys are never returned. */
async function requireSystemAdmin() {
  const { user } = await getCurrentSession();
  return user && user.globalRole === "SYSTEM_ADMIN" ? user : null;
}

const inputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("apple-request") }).strict(),
  z.object({ action: z.literal("apple-certificate"), certificateBase64: z.string().min(1).max(20_000) }).strict(),
  z.object({ action: z.literal("google"), issuerId: z.string().max(40), serviceAccountJson: z.string().min(1).max(10_000) }).strict(),
  z.object({ action: z.literal("remove"), provider: z.enum(["APPLE", "GOOGLE"]) }).strict(),
]);

async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  const user = await requireSystemAdmin();
  if (!user) {
    return Response.json({ error: "SYSTEM_ADMIN_REQUIRED", message: "Only a system administrator can change the wallet pass accounts." }, { status: 403 });
  }
  try {
    const input = inputSchema.parse(await request.json());
    let requestPem: string | undefined;
    if (input.action === "apple-request") requestPem = await startAppleCertificateRequest(user.id);
    else if (input.action === "apple-certificate") await saveAppleCertificate(Buffer.from(input.certificateBase64, "base64"), user.id);
    else if (input.action === "google") await saveGoogleAccount(input.issuerId, input.serviceAccountJson, user.id);
    else await removeWalletProvider(input.provider, user.id);
    return Response.json({ settings: await getWalletSettingsView(), requestPem });
  } catch (error) {
    if (error instanceof WalletSettingsError) return Response.json({ error: "WALLET_INVALID", message: error.message }, { status: 400 });
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return Response.json({ error: "INVALID_REQUEST", message: "That request was not understood." }, { status: 400 });
    }
    logError("Saving the wallet pass account failed", error);
    return Response.json({ error: "WALLET_FAILED", message: "The change could not be saved." }, { status: 500 });
  }
}

export const POST = withRequestContext(postHandler);
