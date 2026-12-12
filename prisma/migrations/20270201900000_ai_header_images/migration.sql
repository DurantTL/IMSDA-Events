-- AI header image generator (#1913 part 2). Additive only.
ALTER TABLE "EventImageLibraryImage" ADD COLUMN "generationPrompt" TEXT,
ADD COLUMN "generationStyle" TEXT;

ALTER TABLE "PlatformSettings" ADD COLUMN "sealedOpenAiKey" TEXT,
ADD COLUMN "openAiKeyLast4" TEXT,
ADD COLUMN "openAiKeySetAt" TIMESTAMP(3),
ADD COLUMN "openAiKeySetByUserId" TEXT,
ADD COLUMN "aiHeaderMonthlyCap" INTEGER NOT NULL DEFAULT 20;

CREATE TABLE "AiImageUsageMonth" (
    "month" TEXT NOT NULL,
    "imagesGenerated" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiImageUsageMonth_pkey" PRIMARY KEY ("month")
);
