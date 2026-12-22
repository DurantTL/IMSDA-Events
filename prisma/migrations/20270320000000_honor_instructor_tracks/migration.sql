-- Training tracks for instructors (Leadership Weekend). Additive: one new table, nothing existing is changed.
-- A row is one choice of the event form's per-attendee track question that an instructor teaches.

-- CreateTable
CREATE TABLE "HonorInstructorTrack" (
    "id" TEXT NOT NULL,
    "instructorId" TEXT NOT NULL,
    "fieldKey" TEXT NOT NULL,
    "choice" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HonorInstructorTrack_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HonorInstructorTrack_instructorId_fieldKey_choice_key" ON "HonorInstructorTrack"("instructorId", "fieldKey", "choice");

-- AddForeignKey
ALTER TABLE "HonorInstructorTrack" ADD CONSTRAINT "HonorInstructorTrack_instructorId_fkey" FOREIGN KEY ("instructorId") REFERENCES "HonorInstructor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
