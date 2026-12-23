import "server-only";
import type { Prisma } from "@prisma/client";

/** How many files were uploaded through one form (#151). A count only, so the form is not deleted out from under them. */
export function countFormUploads(db: Prisma.TransactionClient, eventId: string, formId: string) {
  return db.formUpload.count({ where: { eventId, registrationFormId: formId } });
}
