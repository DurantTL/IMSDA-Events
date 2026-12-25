-- A conference club order remembers the form's request id, so a repeated send returns the first order. Additive only.
ALTER TABLE "ConferenceClubOrder" ADD COLUMN "clientRequestId" TEXT;

CREATE UNIQUE INDEX "ConferenceClubOrder_organizationId_clientRequestId_key" ON "ConferenceClubOrder"("organizationId", "clientRequestId");
