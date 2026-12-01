-- #1690: optional club units. Additive only: one new table, and one new nullable column on ClubRosterMember.
-- Deleting a unit sets each member's unitId and the three role columns to null; it never deletes a roster member.

-- CreateTable
CREATE TABLE "ClubUnit" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clubYear" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "counselorMemberId" TEXT,
    "captainMemberId" TEXT,
    "scribeMemberId" TEXT,
    "createdByAccountId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubUnit_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "ClubRosterMember" ADD COLUMN "unitId" TEXT;

-- CreateIndex
CREATE INDEX "ClubUnit_organizationId_clubYear_idx" ON "ClubUnit"("organizationId", "clubYear");

-- CreateIndex
CREATE UNIQUE INDEX "ClubUnit_organizationId_clubYear_name_key" ON "ClubUnit"("organizationId", "clubYear", "name");

-- CreateIndex
CREATE INDEX "ClubRosterMember_unitId_idx" ON "ClubRosterMember"("unitId");

-- AddForeignKey
ALTER TABLE "ClubRosterMember" ADD CONSTRAINT "ClubRosterMember_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "ClubUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubUnit" ADD CONSTRAINT "ClubUnit_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubUnit" ADD CONSTRAINT "ClubUnit_counselorMemberId_fkey" FOREIGN KEY ("counselorMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubUnit" ADD CONSTRAINT "ClubUnit_captainMemberId_fkey" FOREIGN KEY ("captainMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubUnit" ADD CONSTRAINT "ClubUnit_scribeMemberId_fkey" FOREIGN KEY ("scribeMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE SET NULL ON UPDATE CASCADE;
