-- CreateTable
CREATE TABLE "InformationFormResponseReview" (
    "id" TEXT NOT NULL,
    "responseId" TEXT NOT NULL,
    "handledAt" TIMESTAMP(3),
    "handledByUserId" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "noteUpdatedAt" TIMESTAMP(3),
    "noteUpdatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InformationFormResponseReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InformationFormResponseView" (
    "formId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastViewedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InformationFormResponseView_pkey" PRIMARY KEY ("formId","userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "InformationFormResponseReview_responseId_key" ON "InformationFormResponseReview"("responseId");

-- CreateIndex
CREATE INDEX "InformationFormResponseReview_handledByUserId_idx" ON "InformationFormResponseReview"("handledByUserId");

-- CreateIndex
CREATE INDEX "InformationFormResponseReview_noteUpdatedByUserId_idx" ON "InformationFormResponseReview"("noteUpdatedByUserId");

-- CreateIndex
CREATE INDEX "InformationFormResponseView_userId_idx" ON "InformationFormResponseView"("userId");

-- AddForeignKey
ALTER TABLE "InformationFormResponseReview" ADD CONSTRAINT "InformationFormResponseReview_responseId_fkey" FOREIGN KEY ("responseId") REFERENCES "InformationFormResponse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InformationFormResponseReview" ADD CONSTRAINT "InformationFormResponseReview_handledByUserId_fkey" FOREIGN KEY ("handledByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InformationFormResponseReview" ADD CONSTRAINT "InformationFormResponseReview_noteUpdatedByUserId_fkey" FOREIGN KEY ("noteUpdatedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InformationFormResponseView" ADD CONSTRAINT "InformationFormResponseView_formId_fkey" FOREIGN KEY ("formId") REFERENCES "InformationForm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InformationFormResponseView" ADD CONSTRAINT "InformationFormResponseView_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
