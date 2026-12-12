-- Profile photos for attendee accounts and for adult club members with no account (#1640). Additive: one new table and
-- three PlatformSettings columns (the director-added photos switch, OFF by default); safe to re-run.
-- Applying it in production is a human step.

-- AlterTable
ALTER TABLE "PlatformSettings" ADD COLUMN IF NOT EXISTS "clubMemberPhotosEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "clubMemberPhotosSetAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "clubMemberPhotosSetByUserId" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "MemberProfilePhoto" (
    "id" TEXT NOT NULL,
    "attendeeAccountId" TEXT,
    "rosterMemberId" TEXT,
    "storageKey" TEXT,
    "thumbStorageKey" TEXT,
    "byteSize" INTEGER,
    "checksum" TEXT,
    "uploadedAt" TIMESTAMP(3),
    "addedByName" TEXT,
    "addedByAccountId" TEXT,
    "addedByUserId" TEXT,
    "consentTextVersion" TEXT,
    "removedByStaffAt" TIMESTAMP(3),
    "removedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemberProfilePhoto_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MemberProfilePhoto_one_owner_check" CHECK (("attendeeAccountId" IS NULL) <> ("rosterMemberId" IS NULL))
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "MemberProfilePhoto_attendeeAccountId_key" ON "MemberProfilePhoto"("attendeeAccountId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "MemberProfilePhoto_rosterMemberId_key" ON "MemberProfilePhoto"("rosterMemberId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "MemberProfilePhoto_storageKey_key" ON "MemberProfilePhoto"("storageKey");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "MemberProfilePhoto_thumbStorageKey_key" ON "MemberProfilePhoto"("thumbStorageKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MemberProfilePhoto_removedByUserId_idx" ON "MemberProfilePhoto"("removedByUserId");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "MemberProfilePhoto" ADD CONSTRAINT "MemberProfilePhoto_attendeeAccountId_fkey" FOREIGN KEY ("attendeeAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "MemberProfilePhoto" ADD CONSTRAINT "MemberProfilePhoto_rosterMemberId_fkey" FOREIGN KEY ("rosterMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "MemberProfilePhoto" ADD CONSTRAINT "MemberProfilePhoto_removedByUserId_fkey" FOREIGN KEY ("removedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
