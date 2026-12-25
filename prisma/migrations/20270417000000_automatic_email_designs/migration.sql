-- Block designs for automatic emails (#2190). Additive: one new table, one row per automatic email that has been designed.
CREATE TABLE "AutomaticEmailDesign" (
    "key" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "preheader" TEXT NOT NULL DEFAULT '',
    "document" JSONB NOT NULL,
    "updatedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedSubject" TEXT,
    "publishedPreheader" TEXT,
    "publishedDocument" JSONB,
    "publishedAt" TIMESTAMP(3),
    "publishedByUserId" TEXT,

    CONSTRAINT "AutomaticEmailDesign_pkey" PRIMARY KEY ("key")
);
