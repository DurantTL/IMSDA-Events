-- CreateTable
CREATE TABLE "InformationFormSignatureEvidence" (
    "id" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "responseId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "fieldKey" TEXT NOT NULL,
    "fieldLabel" TEXT NOT NULL,
    "signerName" TEXT NOT NULL,
    "signedText" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "signedAt" TIMESTAMP(3) NOT NULL,
    "ipAddress" TEXT,
    "userAgentHash" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InformationFormSignatureEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InformationFormSignatureEvidence_responseId_idx" ON "InformationFormSignatureEvidence"("responseId");

-- CreateIndex
CREATE INDEX "InformationFormSignatureEvidence_versionId_idx" ON "InformationFormSignatureEvidence"("versionId");

-- CreateIndex
CREATE UNIQUE INDEX "InformationFormSignatureEvidence_formId_idempotencyKey_key" ON "InformationFormSignatureEvidence"("formId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "InformationFormSignatureEvidence" ADD CONSTRAINT "InformationFormSignatureEvidence_formId_fkey" FOREIGN KEY ("formId") REFERENCES "InformationForm"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InformationFormSignatureEvidence" ADD CONSTRAINT "InformationFormSignatureEvidence_responseId_fkey" FOREIGN KEY ("responseId") REFERENCES "InformationFormResponse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InformationFormSignatureEvidence" ADD CONSTRAINT "InformationFormSignatureEvidence_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "InformationFormVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Append-only, like SignatureEvidence (#1265): UPDATE, DELETE and TRUNCATE are refused for everyone. Every foreign key above
-- is RESTRICT, and the event deletion service counts these rows and refuses an event whose forms hold one.
CREATE FUNCTION "InformationFormSignatureEvidence_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'InformationFormSignatureEvidence rows are append-only.' USING ERRCODE = 'AE001';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "InformationFormSignatureEvidence_append_only"
BEFORE UPDATE OR DELETE ON "InformationFormSignatureEvidence"
FOR EACH ROW EXECUTE FUNCTION "InformationFormSignatureEvidence_append_only"();

CREATE TRIGGER "InformationFormSignatureEvidence_no_truncate"
BEFORE TRUNCATE ON "InformationFormSignatureEvidence"
FOR EACH STATEMENT EXECUTE FUNCTION "InformationFormSignatureEvidence_append_only"();

-- The response must belong to the signature's own form, and the version to that form too.
CREATE FUNCTION "InformationFormSignatureEvidence_insert_guard"() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "InformationFormResponse" r WHERE r."id" = NEW."responseId" AND r."formId" = NEW."formId") THEN
    RAISE EXCEPTION 'That response belongs to another form.' USING ERRCODE = 'AE001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "InformationFormVersion" v WHERE v."id" = NEW."versionId" AND v."formId" = NEW."formId") THEN
    RAISE EXCEPTION 'That form version belongs to another form.' USING ERRCODE = 'AE001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "InformationFormSignatureEvidence_insert_guard"
BEFORE INSERT ON "InformationFormSignatureEvidence"
FOR EACH ROW EXECUTE FUNCTION "InformationFormSignatureEvidence_insert_guard"();
