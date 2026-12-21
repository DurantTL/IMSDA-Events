import "server-only";

import type { Prisma } from "@prisma/client";
import { hashUserAgent } from "@/modules/access/tokens";
import { informationFormFields, type InformationFormDefinition } from "@/modules/information-forms/definition";
import { sha256, signerNameFrom } from "@/modules/signatures/domain";

export type InformationSignatureInput = {
  formId: string;
  responseId: string;
  versionId: string;
  definition: InformationFormDefinition;
  /** The answers as stored: only visible questions are in them. */
  answers: Record<string, unknown>;
  signedAt: Date;
  /** The trusted client IP; null or absent when it cannot be resolved. */
  ipAddress?: string | null;
  userAgent?: string | null;
};

/** The key that makes one signature on one response write once, however often the same send is retried. */
export function informationSignatureKey(responseId: string, fieldId: string) {
  return `response:${responseId}:${fieldId}`;
}

/**
 * Records the typed-name signatures an information form response gives, in the same transaction as the response: one
 * append-only row per visible, non-blank signature question, holding the typed name, the exact statement shown, its hash,
 * the moment, the trusted client IP and a hash of the user agent (the same evidence a registration signature keeps).
 */
export async function recordInformationFormSignatures(tx: Prisma.TransactionClient, input: InformationSignatureInput) {
  const userAgentHash = hashUserAgent(input.userAgent ?? null);
  const data: Prisma.InformationFormSignatureEvidenceCreateManyInput[] = [];
  for (const field of informationFormFields(input.definition)) {
    if (field.type !== "SIGNATURE") continue;
    const signerName = signerNameFrom(input.answers[field.key]);
    // The answers are already limited to the questions the form showed, so a stored signature always gets its record.
    if (!signerName) continue;
    const signedText = field.signature?.text ?? "";
    data.push({
      formId: input.formId,
      responseId: input.responseId,
      versionId: input.versionId,
      fieldId: field.id,
      fieldKey: field.key,
      fieldLabel: field.label,
      signerName,
      signedText,
      contentHash: sha256(signedText),
      signedAt: input.signedAt,
      ipAddress: input.ipAddress ?? null,
      userAgentHash,
      idempotencyKey: informationSignatureKey(input.responseId, field.id),
    });
  }
  if (data.length === 0) return { planned: 0, recorded: 0 };
  const result = await tx.informationFormSignatureEvidence.createMany({ data, skipDuplicates: true });
  return { planned: data.length, recorded: result.count };
}
