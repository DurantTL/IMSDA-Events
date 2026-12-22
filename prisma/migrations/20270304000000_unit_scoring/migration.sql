-- #494: optional unit scoring for club meetings. Additive only: two new tables, nothing changed on existing ones.
-- Deleting a meeting note, a unit or a scoring item deletes the scores that point at it.

-- CreateTable
CREATE TABLE "ClubScoringItem" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdByAccountId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubScoringItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubUnitScore" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "meetingNoteId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "updatedByAccountId" TEXT,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubUnitScore_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClubScoringItem_organizationId_name_key" ON "ClubScoringItem"("organizationId", "name");

-- CreateIndex
CREATE INDEX "ClubScoringItem_organizationId_idx" ON "ClubScoringItem"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "ClubUnitScore_meetingNoteId_unitId_itemId_key" ON "ClubUnitScore"("meetingNoteId", "unitId", "itemId");

-- CreateIndex
CREATE INDEX "ClubUnitScore_organizationId_unitId_idx" ON "ClubUnitScore"("organizationId", "unitId");

-- CreateIndex
CREATE INDEX "ClubUnitScore_itemId_idx" ON "ClubUnitScore"("itemId");

-- AddForeignKey
ALTER TABLE "ClubScoringItem" ADD CONSTRAINT "ClubScoringItem_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubUnitScore" ADD CONSTRAINT "ClubUnitScore_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubUnitScore" ADD CONSTRAINT "ClubUnitScore_meetingNoteId_fkey" FOREIGN KEY ("meetingNoteId") REFERENCES "ClubMeetingNote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubUnitScore" ADD CONSTRAINT "ClubUnitScore_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "ClubUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubUnitScore" ADD CONSTRAINT "ClubUnitScore_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "ClubScoringItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
