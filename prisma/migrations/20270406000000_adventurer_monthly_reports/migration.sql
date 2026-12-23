-- The Adventurer clubs' own monthly report and its conference switch. Additive: two new tables; no row means off.
CREATE TABLE "AdventurerMonthlyReportSetting" (
    "id" TEXT NOT NULL DEFAULT 'single',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "startMonth" TEXT,
    "dueDay" INTEGER,
    "updatedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdventurerMonthlyReportSetting_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AdventurerMonthlyReport" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clubYear" TEXT NOT NULL,
    "reportMonth" TEXT NOT NULL,
    "status" "ClubReportStatus" NOT NULL DEFAULT 'DRAFT',
    "answers" JSONB NOT NULL,
    "definition" JSONB NOT NULL,
    "totalPoints" INTEGER,
    "firstSubmittedAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "submittedByAccountId" TEXT,
    "updatedByAccountId" TEXT,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdventurerMonthlyReport_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AdventurerMonthlyReport_organizationId_reportMonth_key" ON "AdventurerMonthlyReport"("organizationId", "reportMonth");
CREATE INDEX "AdventurerMonthlyReport_status_reportMonth_idx" ON "AdventurerMonthlyReport"("status", "reportMonth");

ALTER TABLE "AdventurerMonthlyReport" ADD CONSTRAINT "AdventurerMonthlyReport_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
