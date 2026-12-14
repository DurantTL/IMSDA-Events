-- Regional and custom honors: a label on each honor, and the page a regional honor is described on.
CREATE TYPE "HonorKind" AS ENUM ('STANDARD', 'REGIONAL', 'CUSTOM');

ALTER TABLE "Honor" ADD COLUMN "kind" "HonorKind" NOT NULL DEFAULT 'STANDARD';
ALTER TABLE "Honor" ADD COLUMN "sourceUrl" TEXT;

CREATE INDEX "Honor_kind_idx" ON "Honor"("kind");
