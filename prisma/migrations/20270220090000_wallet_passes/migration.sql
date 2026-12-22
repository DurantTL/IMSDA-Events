-- Apple and Google Wallet account settings (#267). One row per provider; nothing is stored until a system administrator adds an account.
CREATE TABLE "WalletProviderSetting" (
    "id" TEXT NOT NULL,
    "sealedCredentials" TEXT,
    "identifier" TEXT,
    "teamId" TEXT,
    "expiresAt" TIMESTAMP(3),
    "requestedAt" TIMESTAMP(3),
    "updatedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WalletProviderSetting_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "WalletProviderSetting_provider_check" CHECK ("id" IN ('APPLE', 'GOOGLE'))
);
