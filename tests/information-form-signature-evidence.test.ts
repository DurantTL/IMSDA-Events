import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { informationSignatureKey, recordInformationFormSignatures } from "@/modules/information-forms/signatures";
import { sha256 } from "@/modules/signatures/domain";
import { parseInformationFormDefinition } from "@/modules/information-forms/definition";

const statement = "I agree to the statement above.";
const definition = parseInformationFormDefinition({
  title: "Synthetic agreement",
  description: "",
  confirmationMessage: "Thank you.",
  sections: [{
    id: "section_sign", title: "Sign", description: "",
    fields: [
      { id: "f_sig", key: "signed_name", label: "Your signature", helpText: "", type: "SIGNATURE", scope: "REGISTRATION", required: true, options: [], signature: { text: statement } },
      { id: "f_opt", key: "second_name", label: "Second signature", helpText: "", type: "SIGNATURE", scope: "REGISTRATION", required: false, options: [], signature: { text: statement } },
    ],
  }],
});

function tx() {
  const createMany = vi.fn().mockResolvedValue({ count: 1 });
  return { createMany, client: { informationFormSignatureEvidence: { createMany } } as never };
}

describe("information form signature evidence", () => {
  it("writes one append-only row per signed question with the statement, hash, time, IP and agent hash", async () => {
    const { createMany, client } = tx();
    const signedAt = new Date("2026-12-21T12:00:00Z");
    const result = await recordInformationFormSignatures(client, { formId: "form-1", responseId: "resp-1", versionId: "v1", definition, answers: { signed_name: "  Sample Person " }, signedAt, ipAddress: "203.0.113.9", userAgent: "Synthetic Browser" });
    expect(result).toEqual({ planned: 1, recorded: 1 });
    const data = createMany.mock.calls[0]![0].data as Array<Record<string, unknown>>;
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({
      formId: "form-1", responseId: "resp-1", versionId: "v1", fieldKey: "signed_name", signerName: "Sample Person",
      signedText: statement, contentHash: sha256(statement), signedAt, ipAddress: "203.0.113.9",
      idempotencyKey: informationSignatureKey("resp-1", "f_sig"),
    });
    expect(typeof data[0]!.userAgentHash).toBe("string");
    expect(data[0]!.userAgentHash).not.toBe("Synthetic Browser");
    expect(createMany.mock.calls[0]![0].skipDuplicates).toBe(true);
  });

  it("writes nothing when no signature was typed, and keeps a missing IP as null", async () => {
    const empty = tx();
    expect(await recordInformationFormSignatures(empty.client, { formId: "form-1", responseId: "resp-1", versionId: "v1", definition, answers: { signed_name: "   " }, signedAt: new Date() })).toEqual({ planned: 0, recorded: 0 });
    expect(empty.createMany).not.toHaveBeenCalled();
    const noIp = tx();
    await recordInformationFormSignatures(noIp.client, { formId: "form-1", responseId: "resp-1", versionId: "v1", definition, answers: { signed_name: "A", second_name: "B" }, signedAt: new Date() });
    const rows = noIp.createMany.mock.calls[0]![0].data as Array<{ ipAddress: unknown }>;
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.ipAddress === null)).toBe(true);
  });
});
