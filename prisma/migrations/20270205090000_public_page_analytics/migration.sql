-- Public site page analytics (#1560): daily counts per route pattern, and redacted server-error messages. Aggregate only.
CREATE TABLE "PublicPageDaily" (
    "day" DATE NOT NULL,
    "route" TEXT NOT NULL,
    "bot" BOOLEAN NOT NULL DEFAULT false,
    "views" INTEGER NOT NULL DEFAULT 0,
    "visits" INTEGER NOT NULL DEFAULT 0,
    "notFound" INTEGER NOT NULL DEFAULT 0,
    "serverErrors" INTEGER NOT NULL DEFAULT 0,
    "timed" INTEGER NOT NULL DEFAULT 0,
    "under200" INTEGER NOT NULL DEFAULT 0,
    "under500" INTEGER NOT NULL DEFAULT 0,
    "under1000" INTEGER NOT NULL DEFAULT 0,
    "under2000" INTEGER NOT NULL DEFAULT 0,
    "over2000" INTEGER NOT NULL DEFAULT 0,
    "lastNotFoundAt" TIMESTAMP(3),
    "lastErrorAt" TIMESTAMP(3),

    CONSTRAINT "PublicPageDaily_pkey" PRIMARY KEY ("day","route","bot")
);

CREATE INDEX "PublicPageDaily_day_idx" ON "PublicPageDaily"("day");

CREATE TABLE "PublicErrorDaily" (
    "day" DATE NOT NULL,
    "route" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicErrorDaily_pkey" PRIMARY KEY ("day","route","message")
);

CREATE INDEX "PublicErrorDaily_day_idx" ON "PublicErrorDaily"("day");
