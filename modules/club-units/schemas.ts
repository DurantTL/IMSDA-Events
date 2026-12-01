import { z } from "zod";
import { UNIT_NAME_MAX, normalizeUnitName } from "@/modules/club-units/domain";

const name = z.string()
  .transform(normalizeUnitName)
  .pipe(z.string()
    .min(1, "Enter a unit name.")
    .max(UNIT_NAME_MAX, `The name can be at most ${UNIT_NAME_MAX} characters.`)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "The name can't hold control characters."));

const memberRef = z.string().trim().min(1).max(64).nullable();

export const clubUnitCreateSchema = z.object({ name }).strict();

/** Any of the four may be sent; a role set to null clears it. */
export const clubUnitUpdateSchema = z.object({
  name: name.optional(),
  counselorMemberId: memberRef.optional(),
  captainMemberId: memberRef.optional(),
  scribeMemberId: memberRef.optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Send at least one change.");

/** Places a member in a unit, or in none (`unitId` null). */
export const clubUnitAssignSchema = z.object({
  memberId: z.string().trim().min(1).max(64),
  unitId: z.string().trim().min(1).max(64).nullable(),
}).strict();

export type ClubUnitCreateInput = z.infer<typeof clubUnitCreateSchema>;
export type ClubUnitUpdateInput = z.infer<typeof clubUnitUpdateSchema>;
export type ClubUnitAssignInput = z.infer<typeof clubUnitAssignSchema>;
