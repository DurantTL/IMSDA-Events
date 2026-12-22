-- Morning summary of submitted Monthly Records.

ALTER TYPE "MessageTemplateKey" ADD VALUE 'MONTHLY_REPORT_SUBMITTED_SUMMARY';

CREATE TABLE "MonthlyReportNoticeSetting" (
    "id" TEXT NOT NULL,
    "recipients" TEXT[],
    "lastSummaryDate" TEXT,
    "updatedByUserId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MonthlyReportNoticeSetting_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MonthlyReportNotice" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "resubmitted" BOOLEAN NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "MonthlyReportNotice_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MonthlyReportNotice_sentAt_submittedAt_idx" ON "MonthlyReportNotice"("sentAt", "submittedAt");
CREATE INDEX "MonthlyReportNotice_reportId_idx" ON "MonthlyReportNotice"("reportId");

ALTER TABLE "MonthlyReportNotice" ADD CONSTRAINT "MonthlyReportNotice_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "ClubMonthlyReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
