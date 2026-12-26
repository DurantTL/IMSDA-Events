-- The adult a replier chose to copy on a youth director request, so later replies keep that choice.
ALTER TABLE "ProblemReport" ADD COLUMN "supportCopyTo" TEXT;
