-- #1702: optional club quizzes (practice mode). Additive only: two new tables, nothing changed on existing ones.
-- Practice runs are scored and shown, never stored. Deleting a quiz deletes its questions.

-- CreateTable
CREATE TABLE "ClubQuiz" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "timeLimitMinutes" INTEGER,
    "createdByAccountId" TEXT,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClubQuiz_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClubQuizQuestion" (
    "id" TEXT NOT NULL,
    "quizId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "prompt" TEXT NOT NULL,
    "choices" JSONB NOT NULL,
    "correctIndex" INTEGER NOT NULL,

    CONSTRAINT "ClubQuizQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClubQuiz_organizationId_idx" ON "ClubQuiz"("organizationId");

-- CreateIndex
CREATE INDEX "ClubQuizQuestion_quizId_position_idx" ON "ClubQuizQuestion"("quizId", "position");

-- AddForeignKey
ALTER TABLE "ClubQuiz" ADD CONSTRAINT "ClubQuiz_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClubQuizQuestion" ADD CONSTRAINT "ClubQuizQuestion_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "ClubQuiz"("id") ON DELETE CASCADE ON UPDATE CASCADE;
