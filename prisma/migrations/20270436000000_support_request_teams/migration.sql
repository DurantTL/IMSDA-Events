-- Who a support request is for, so the youth director or Clubs Administrator can answer theirs. Additive only.
CREATE TYPE "SupportTeam" AS ENUM ('SYSTEM', 'YOUTH', 'CLUBS');

ALTER TABLE "ProblemReport" ADD COLUMN "team" "SupportTeam" NOT NULL DEFAULT 'SYSTEM';

CREATE INDEX "ProblemReport_team_status_idx" ON "ProblemReport"("team", "status");

ALTER TYPE "MessageTemplateKey" ADD VALUE 'SUPPORT_REQUEST_ASSIGNED';
