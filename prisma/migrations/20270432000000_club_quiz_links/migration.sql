-- #1702: quiz share links with one counted attempt, their results, and conference-written quizzes. Additive only:
-- one new table, one new nullable column, and ClubQuiz.organizationId may now be null (a conference quiz).

-- AlterTable
ALTER TABLE "ClubQuiz" ADD COLUMN "publishedAt" TIMESTAMP(3);
ALTER TABLE "ClubQuiz" ALTER COLUMN "organizationId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "ClubQuizShare" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "quizId" TEXT NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "rosterMemberId" TEXT,
    "unitId" TEXT,
    "unitName" TEXT,
    "createdByAccountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "quizVersion" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "correct" INTEGER,
    "total" INTEGER,

    CONSTRAINT "ClubQuizShare_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClubQuizShare_tokenHash_key" ON "ClubQuizShare"("tokenHash");

-- CreateIndex
CREATE INDEX "ClubQuizShare_organizationId_quizId_idx" ON "ClubQuizShare"("organizationId", "quizId");

-- CreateIndex
CREATE INDEX "ClubQuizShare_quizId_idx" ON "ClubQuizShare"("quizId");

-- CreateIndex
CREATE INDEX "ClubQuizShare_rosterMemberId_idx" ON "ClubQuizShare"("rosterMemberId");

-- CreateIndex
CREATE INDEX "ClubQuizShare_unitId_idx" ON "ClubQuizShare"("unitId");

-- AddForeignKey
ALTER TABLE "ClubQuizShare" ADD CONSTRAINT "ClubQuizShare_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubQuizShare" ADD CONSTRAINT "ClubQuizShare_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "ClubQuiz"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubQuizShare" ADD CONSTRAINT "ClubQuizShare_rosterMemberId_fkey" FOREIGN KEY ("rosterMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubQuizShare" ADD CONSTRAINT "ClubQuizShare_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "ClubUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
