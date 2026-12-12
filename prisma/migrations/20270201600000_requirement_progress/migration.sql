-- Requirement tracking (#1689), honors first. Additive: one new table for ticked requirements. Nothing is written until a
-- club switches the optional tool on and a leader ticks a requirement. `kind`/`subjectId` are generic so class
-- requirements can use the same table later. Applying it in production is a human step.

-- CreateTable
CREATE TABLE "RequirementProgress" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "kind" "RequirementSubject" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "requirementKey" TEXT NOT NULL,
    "requirementSetId" TEXT,
    "completedOn" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "signedOffByAccountId" TEXT,
    "signedOffByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RequirementProgress_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RequirementProgress_organizationId_personId_kind_subjectId__key" ON "RequirementProgress"("organizationId", "personId", "kind", "subjectId", "requirementKey");

-- CreateIndex
CREATE INDEX "RequirementProgress_personId_kind_subjectId_idx" ON "RequirementProgress"("personId", "kind", "subjectId");

-- AddForeignKey
ALTER TABLE "RequirementProgress" ADD CONSTRAINT "RequirementProgress_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequirementProgress" ADD CONSTRAINT "RequirementProgress_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequirementProgress" ADD CONSTRAINT "RequirementProgress_requirementSetId_fkey" FOREIGN KEY ("requirementSetId") REFERENCES "RequirementSet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequirementProgress" ADD CONSTRAINT "RequirementProgress_signedOffByAccountId_fkey" FOREIGN KEY ("signedOffByAccountId") REFERENCES "AttendeeAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequirementProgress" ADD CONSTRAINT "RequirementProgress_signedOffByUserId_fkey" FOREIGN KEY ("signedOffByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A tick has a calendar date, and at most one signer (never both an account and a staff user).
ALTER TABLE "RequirementProgress" ADD CONSTRAINT "RequirementProgress_completedOn_format" CHECK ("completedOn" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$');
ALTER TABLE "RequirementProgress" ADD CONSTRAINT "RequirementProgress_one_signer" CHECK ("signedOffByAccountId" IS NULL OR "signedOffByUserId" IS NULL);
