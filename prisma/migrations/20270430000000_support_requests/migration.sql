-- Support requests: questions and ideas beside problem reports, with replies. Additive only; old rows are problems.
CREATE TYPE "SupportRequestKind" AS ENUM ('PROBLEM', 'QUESTION', 'IDEA');

ALTER TABLE "ProblemReport" ADD COLUMN "kind" "SupportRequestKind" NOT NULL DEFAULT 'PROBLEM';
ALTER TABLE "ProblemReport" ADD COLUMN "attendeeAccountId" TEXT;
ALTER TABLE "ProblemReport" ADD COLUMN "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "ProblemReport" SET "lastActivityAt" = "createdAt";

CREATE TABLE "ProblemReportReply" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "fromTeam" BOOLEAN NOT NULL,
    "authorUserId" TEXT,
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProblemReportReply_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ProblemReport_userId_idx" ON "ProblemReport"("userId");
CREATE INDEX "ProblemReport_attendeeAccountId_idx" ON "ProblemReport"("attendeeAccountId");
CREATE INDEX "ProblemReportReply_reportId_createdAt_idx" ON "ProblemReportReply"("reportId", "createdAt");

ALTER TABLE "ProblemReportReply" ADD CONSTRAINT "ProblemReportReply_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "ProblemReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TYPE "MessageTemplateKey" ADD VALUE 'SUPPORT_REQUEST_REPLY';
