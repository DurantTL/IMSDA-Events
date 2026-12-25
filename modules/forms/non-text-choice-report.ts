import type { PrismaClient } from "@prisma/client";
import { answerIsGiven, choiceAffectsPrice, registrationFormDefinitionSchema } from "@/modules/forms/definition";

/** Stored one-choice answers that are not text, by registration. Reads only; returns ids and counts, never answers. */
export async function reportNonTextChoiceAnswers(client: Pick<PrismaClient, "registration">) {
  const rows: Array<{ registrationId: string; answers: number; priceAffecting: number }> = [];
  let scanned = 0;
  let cursor: string | undefined;
  for (;;) {
    const batch = await client.registration.findMany({
      where: { publicFormSubmission: { isNot: null } },
      orderBy: { id: "asc" },
      take: 200,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      select: {
        id: true,
        attendees: { select: { formResponses: true } },
        operations: { where: { type: "AMENDMENT" }, orderBy: { createdAt: "desc" }, take: 1, select: { afterSnapshot: true } },
        publicFormSubmission: { select: { responses: true, formVersion: { select: { definition: true } } } },
      },
    });
    for (const registration of batch) {
      const parsed = registrationFormDefinitionSchema.safeParse(registration.publicFormSubmission?.formVersion.definition);
      if (!parsed.success) continue;
      scanned += 1;
      // The latest amendment's registration answers, else the original submission's.
      const latest = record(record(registration.operations[0]?.afterSnapshot).registrationResponses);
      const registrationAnswers = Object.keys(latest).length > 0 ? latest : record(registration.publicFormSubmission?.responses);
      let answers = 0;
      let priceAffecting = 0;
      for (const field of parsed.data.sections.flatMap((section) => section.fields)) {
        if (field.type !== "SELECT" && field.type !== "RADIO") continue;
        const holders = field.scope === "ATTENDEE" ? registration.attendees.map((attendee) => record(attendee.formResponses)) : [registrationAnswers];
        const found = holders.filter((holder) => typeof holder[field.key] !== "string" && answerIsGiven(holder[field.key])).length;
        answers += found;
        if (choiceAffectsPrice(parsed.data, field)) priceAffecting += found;
      }
      if (answers > 0) rows.push({ registrationId: registration.id, answers, priceAffecting });
    }
    if (batch.length < 200) return { scanned, rows };
    cursor = batch[batch.length - 1]!.id;
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
