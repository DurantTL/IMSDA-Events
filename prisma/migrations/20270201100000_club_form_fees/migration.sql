-- Club-made form fees (#2100). Additive: a nullable fee on the form, the amount owed on a reply (and when a Paid tick closed its card charge), and the link from a club
-- charge back to the reply it was made for. Nothing is written until a director sets a fee on a draft form. Applying it in
-- production is a human step.

-- AlterTable
ALTER TABLE "ClubMadeForm" ADD COLUMN "fee" JSONB;

-- AlterTable
ALTER TABLE "ClubMadeFormReply" ADD COLUMN "feeCents" INTEGER;
ALTER TABLE "ClubMadeFormReply" ADD COLUMN "cardClosedByTickAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ClubCharge" ADD COLUMN "formReplyId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "ClubCharge_formReplyId_key" ON "ClubCharge"("formReplyId");

-- AddForeignKey
ALTER TABLE "ClubCharge" ADD CONSTRAINT "ClubCharge_formReplyId_fkey" FOREIGN KEY ("formReplyId") REFERENCES "ClubMadeFormReply"("id") ON DELETE SET NULL ON UPDATE CASCADE;
