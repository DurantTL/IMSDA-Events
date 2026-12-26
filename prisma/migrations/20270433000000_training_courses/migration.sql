-- #493: volunteer training courses the conference writes, private one-person course links, and completions. Additive only:
-- five new tables.

-- CreateTable
CREATE TABLE "TrainingCourse" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "passPercent" INTEGER NOT NULL,
    "validMonths" INTEGER,
    "publishedAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrainingCourse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrainingCourseLesson" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,

    CONSTRAINT "TrainingCourseLesson_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrainingCourseQuestion" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "prompt" TEXT NOT NULL,
    "choices" JSONB NOT NULL,
    "correctIndex" INTEGER NOT NULL,

    CONSTRAINT "TrainingCourseQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrainingCourseLink" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "rosterMemberId" TEXT NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "createdByAccountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "openedLessons" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "progressVersion" TIMESTAMP(3),
    "passedAt" TIMESTAMP(3),

    CONSTRAINT "TrainingCourseLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrainingCourseCompletion" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "courseId" TEXT,
    "courseTitle" TEXT NOT NULL,
    "completedOn" DATE NOT NULL,
    "expiresOn" DATE,
    "correct" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrainingCourseCompletion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TrainingCourseLesson_courseId_position_idx" ON "TrainingCourseLesson"("courseId", "position");

-- CreateIndex
CREATE INDEX "TrainingCourseQuestion_courseId_position_idx" ON "TrainingCourseQuestion"("courseId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "TrainingCourseLink_tokenHash_key" ON "TrainingCourseLink"("tokenHash");

-- CreateIndex
CREATE INDEX "TrainingCourseLink_organizationId_courseId_idx" ON "TrainingCourseLink"("organizationId", "courseId");

-- CreateIndex
-- One link for each course and roster row, so two requests at once cannot leave two that can each be passed.
CREATE UNIQUE INDEX "TrainingCourseLink_courseId_rosterMemberId_key" ON "TrainingCourseLink"("courseId", "rosterMemberId");

-- CreateIndex
CREATE INDEX "TrainingCourseLink_rosterMemberId_idx" ON "TrainingCourseLink"("rosterMemberId");

-- CreateIndex
CREATE INDEX "TrainingCourseCompletion_organizationId_personId_idx" ON "TrainingCourseCompletion"("organizationId", "personId");

-- CreateIndex
CREATE INDEX "TrainingCourseCompletion_personId_idx" ON "TrainingCourseCompletion"("personId");

-- CreateIndex
CREATE INDEX "TrainingCourseCompletion_courseId_idx" ON "TrainingCourseCompletion"("courseId");

-- AddForeignKey
ALTER TABLE "TrainingCourseLesson" ADD CONSTRAINT "TrainingCourseLesson_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "TrainingCourse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingCourseQuestion" ADD CONSTRAINT "TrainingCourseQuestion_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "TrainingCourse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingCourseLink" ADD CONSTRAINT "TrainingCourseLink_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingCourseLink" ADD CONSTRAINT "TrainingCourseLink_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "TrainingCourse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingCourseLink" ADD CONSTRAINT "TrainingCourseLink_rosterMemberId_fkey" FOREIGN KEY ("rosterMemberId") REFERENCES "ClubRosterMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingCourseCompletion" ADD CONSTRAINT "TrainingCourseCompletion_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingCourseCompletion" ADD CONSTRAINT "TrainingCourseCompletion_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingCourseCompletion" ADD CONSTRAINT "TrainingCourseCompletion_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "TrainingCourse"("id") ON DELETE SET NULL ON UPDATE CASCADE;

