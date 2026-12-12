-- Additive: saved people lists for the form creator (#2185). Two new tables and one enum; no existing row or value changes.

-- CreateEnum
CREATE TYPE "FormRosterEntrySource" AS ENUM ('PASTED', 'MANUAL', 'PERSON');

-- CreateTable
CREATE TABLE "FormRoster" (
    "id" TEXT NOT NULL,
    "scope" "InformationFormScope" NOT NULL,
    "eventId" TEXT,
    "scopeKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FormRoster_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FormRosterEntry" (
    "id" TEXT NOT NULL,
    "rosterId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "source" "FormRosterEntrySource" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FormRosterEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FormRoster_scopeKey_name_key" ON "FormRoster"("scopeKey", "name");

-- CreateIndex
CREATE INDEX "FormRoster_scope_updatedAt_idx" ON "FormRoster"("scope", "updatedAt");

-- CreateIndex
CREATE INDEX "FormRoster_eventId_updatedAt_idx" ON "FormRoster"("eventId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FormRosterEntry_rosterId_email_key" ON "FormRosterEntry"("rosterId", "email");

-- CreateIndex
CREATE INDEX "FormRosterEntry_rosterId_createdAt_idx" ON "FormRosterEntry"("rosterId", "createdAt");

-- AddForeignKey
ALTER TABLE "FormRoster" ADD CONSTRAINT "FormRoster_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FormRoster" ADD CONSTRAINT "FormRoster_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FormRosterEntry" ADD CONSTRAINT "FormRosterEntry_rosterId_fkey" FOREIGN KEY ("rosterId") REFERENCES "FormRoster"("id") ON DELETE CASCADE ON UPDATE CASCADE;
