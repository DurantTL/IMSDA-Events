import "server-only";

import { createPrivateKey } from "node:crypto";
import { logWarn } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { openSecret, sealSecret } from "@/lib/secret-box";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { AppleCertificateError, createCertificateRequest, readPassCertificate } from "@/modules/wallet/apple-certificate";
import type { AppleSigner } from "@/modules/wallet/apple-pass";
import { APPLE_WWDR_G4_PEM } from "@/modules/wallet/apple-wwdr";
import type { GoogleSigner } from "@/modules/wallet/google-pass";

/**
 * The Apple and Google Wallet accounts (#267), set on Platform settings by a system administrator. Keys are sealed at
 * rest and never returned to a page, logged or put in an audit row.
 */

export type WalletProvider = "APPLE" | "GOOGLE";

export type WalletSettingsView = {
  apple: { ready: boolean; expired: boolean; passTypeId: string | null; teamId: string | null; expiresAt: string | null; requestPending: boolean };
  google: { ready: boolean; issuerId: string | null; clientEmail: string | null };
};

export class WalletSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WalletSettingsError";
  }
}

type AppleSecrets = { certificatePem?: string; privateKeyPem?: string; pendingKeyPem?: string };
type GoogleSecrets = { clientEmail: string; privateKeyPem: string };

const purpose = (provider: WalletProvider) => `wallet-provider:${provider}`;

function open<T>(provider: WalletProvider, sealed: string | null | undefined): T | null {
  if (!sealed) return null;
  try {
    return JSON.parse(openSecret(sealed, purpose(provider))) as T;
  } catch (error) {
    logWarn("A Wallet account setting could not be read.", { provider, error: error instanceof Error ? error.name : typeof error });
    return null;
  }
}

function seal(provider: WalletProvider, value: AppleSecrets | GoogleSecrets) {
  try {
    return sealSecret(JSON.stringify(value), purpose(provider));
  } catch {
    throw new WalletSettingsError("The key could not be stored because the server's encryption key is not set up.");
  }
}

const findRow = (provider: WalletProvider) => getPrisma().walletProviderSetting.findUnique({ where: { id: provider } });

/** Which providers can issue a pass now. Reads no secrets. */
export async function readyWalletProviders(now = new Date()): Promise<WalletProvider[]> {
  const rows = await getPrisma().walletProviderSetting.findMany({
    select: { id: true, identifier: true, expiresAt: true, sealedCredentials: true },
  });
  // A key that cannot be opened (a lost or changed encryption key) offers no button.
  return (["APPLE", "GOOGLE"] as const).filter((provider) => rows.some(
    (row) => row.id === provider && row.identifier && (!row.expiresAt || row.expiresAt > now) && open(provider, row.sealedCredentials),
  ));
}

export async function getWalletSettingsView(now = new Date()): Promise<WalletSettingsView> {
  const [apple, google] = await Promise.all([findRow("APPLE"), findRow("GOOGLE")]);
  const expired = Boolean(apple?.expiresAt && apple.expiresAt <= now);
  return {
    apple: {
      ready: Boolean(apple?.identifier) && !expired && Boolean(open("APPLE", apple?.sealedCredentials)),
      expired,
      passTypeId: apple?.identifier ?? null,
      teamId: apple?.teamId ?? null,
      expiresAt: apple?.expiresAt?.toISOString() ?? null,
      requestPending: Boolean(apple?.requestedAt),
    },
    google: {
      ready: Boolean(google?.identifier && open("GOOGLE", google.sealedCredentials)),
      issuerId: google?.identifier ?? null,
      clientEmail: google?.identifier ? open<GoogleSecrets>("GOOGLE", google.sealedCredentials)?.clientEmail ?? null : null,
    },
  };
}

type RowData = {
  sealedCredentials: string | null;
  identifier?: string | null;
  teamId?: string | null;
  expiresAt?: Date | null;
  requestedAt?: Date | null;
};

async function writeRow(provider: WalletProvider, data: RowData, actorUserId: string, action: string, summary: string) {
  await getPrisma().$transaction(async (tx) => {
    await tx.walletProviderSetting.upsert({
      where: { id: provider },
      update: { ...data, updatedByUserId: actorUserId },
      create: { id: provider, ...data, updatedByUserId: actorUserId },
    });
    await writeAuditLog({ actorUserId, action, entityType: "WalletProviderSetting", entityId: provider, summary }, tx);
  });
}

/** Makes a new key and request. A certificate already in use keeps working until the new one is uploaded. */
export async function startAppleCertificateRequest(actorUserId: string, now = new Date()) {
  const row = await findRow("APPLE");
  const opened = open<AppleSecrets>("APPLE", row?.sealedCredentials);
  if (row?.sealedCredentials && !opened) {
    throw new WalletSettingsError("The saved Apple certificate cannot be read, so it was left alone. Check the server's encryption key, or remove the Apple account first.");
  }
  const current = opened ?? {};
  const request = createCertificateRequest("Wallet passes");
  await writeRow(
    "APPLE",
    { sealedCredentials: seal("APPLE", { ...current, pendingKeyPem: request.privateKeyPem }), requestedAt: now },
    actorUserId,
    "WALLET_APPLE_REQUEST_CREATED",
    "Made an Apple Wallet certificate request.",
  );
  return request.requestPem;
}

export async function saveAppleCertificate(file: Buffer, actorUserId: string, now = new Date()) {
  const row = await findRow("APPLE");
  const current = open<AppleSecrets>("APPLE", row?.sealedCredentials);
  if (!current?.pendingKeyPem) throw new WalletSettingsError("Download a certificate request first, then upload the certificate Apple makes from it.");
  let read;
  try {
    read = readPassCertificate(file, current.pendingKeyPem, APPLE_WWDR_G4_PEM, now);
  } catch (error) {
    if (error instanceof AppleCertificateError) throw new WalletSettingsError(error.message);
    throw error;
  }
  await writeRow(
    "APPLE",
    {
      sealedCredentials: seal("APPLE", { certificatePem: read.certificatePem, privateKeyPem: current.pendingKeyPem }),
      identifier: read.passTypeId,
      teamId: read.teamId,
      expiresAt: read.expiresAt,
      requestedAt: null,
    },
    actorUserId,
    "WALLET_APPLE_CERTIFICATE_SET",
    "Saved the Apple Wallet pass certificate.",
  );
}

export async function saveGoogleAccount(rawIssuerId: string, serviceAccountJson: string, actorUserId: string) {
  const issuerId = rawIssuerId.trim();
  if (!/^\d{6,30}$/.test(issuerId)) throw new WalletSettingsError("The Issuer ID is the long number shown in the Google Pay & Wallet Console.");
  let account: { type?: unknown; client_email?: unknown; private_key?: unknown };
  try {
    account = JSON.parse(serviceAccountJson) as typeof account;
  } catch {
    throw new WalletSettingsError("That is not the service account key file. Upload the .json file Google Cloud gave you.");
  }
  if (account?.type !== "service_account" || typeof account.client_email !== "string" || typeof account.private_key !== "string") {
    throw new WalletSettingsError("That is not a service account key file.");
  }
  try {
    if (createPrivateKey(account.private_key).asymmetricKeyType !== "rsa") throw new Error("not RSA");
  } catch {
    throw new WalletSettingsError("The private key in that file could not be read.");
  }
  await writeRow(
    "GOOGLE",
    { sealedCredentials: seal("GOOGLE", { clientEmail: account.client_email, privateKeyPem: account.private_key }), identifier: issuerId },
    actorUserId,
    "WALLET_GOOGLE_ACCOUNT_SET",
    "Saved the Google Wallet account.",
  );
}

export async function removeWalletProvider(provider: WalletProvider, actorUserId: string) {
  await writeRow(
    provider,
    { sealedCredentials: null, identifier: null, teamId: null, expiresAt: null, requestedAt: null },
    actorUserId,
    "WALLET_PROVIDER_REMOVED",
    `Removed the ${provider === "APPLE" ? "Apple" : "Google"} Wallet account.`,
  );
}

export async function readAppleSigner(): Promise<AppleSigner | null> {
  const row = await findRow("APPLE");
  const secrets = open<AppleSecrets>("APPLE", row?.sealedCredentials);
  if (!row?.identifier || !row.teamId || !secrets?.certificatePem || !secrets.privateKeyPem) return null;
  return {
    certificatePem: secrets.certificatePem,
    privateKeyPem: secrets.privateKeyPem,
    issuerPem: APPLE_WWDR_G4_PEM,
    passTypeId: row.identifier,
    teamId: row.teamId,
  };
}

export async function readGoogleSigner(): Promise<GoogleSigner | null> {
  const row = await findRow("GOOGLE");
  const secrets = open<GoogleSecrets>("GOOGLE", row?.sealedCredentials);
  if (!row?.identifier || !secrets) return null;
  return { issuerId: row.identifier, clientEmail: secrets.clientEmail, privateKeyPem: secrets.privateKeyPem };
}
