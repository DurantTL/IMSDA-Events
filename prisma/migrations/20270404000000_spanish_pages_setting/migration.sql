-- Spanish pages switch (#2057). Off by default: nothing changes until a system administrator turns it on.
ALTER TABLE "PlatformSettings"
  ADD COLUMN "spanishPagesEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "spanishPagesSetAt" TIMESTAMP(3),
  ADD COLUMN "spanishPagesSetByUserId" TEXT;
