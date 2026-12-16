import { z } from "zod";
import { isCalendarDate } from "@/modules/calendar/domain";
import {
  EQUIPMENT_CONDITIONS,
  EQUIPMENT_LOCATION_MAX,
  EQUIPMENT_NAME_MAX,
  EQUIPMENT_NOTES_MAX,
  EQUIPMENT_QUANTITY_MAX,
  normalizeEquipmentNotes,
  normalizeEquipmentText,
} from "@/modules/club-equipment/domain";

const noControl = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
const noControlExceptNewline = (value: string) => !/[\u0000-\u0009\u000b-\u001f\u007f]/.test(value);
const text = (label: string, max: number, multiline = false) => z.string()
  .transform(multiline ? normalizeEquipmentNotes : normalizeEquipmentText)
  .pipe(z.string().max(max, `${label} can be at most ${max} characters.`).refine(multiline ? noControlExceptNewline : noControl, `${label} can't hold control characters.`));

const name = text("The name", EQUIPMENT_NAME_MAX).pipe(z.string().min(1, "Enter a name."));
const quantity = z.number({ error: "Enter how many." }).int("Enter a whole number.").min(1, "Enter at least 1.").max(EQUIPMENT_QUANTITY_MAX, `Enter at most ${EQUIPMENT_QUANTITY_MAX}.`);
const condition = z.enum(EQUIPMENT_CONDITIONS, { error: "Choose a condition." });
const optionalText = (label: string, max: number, multiline = false) => text(label, max, multiline).transform((value) => value || null).nullable();
const id = z.string().trim().min(1).max(64);

export const clubEquipmentCreateSchema = z.object({
  name,
  quantity,
  condition,
  location: optionalText("The location", EQUIPMENT_LOCATION_MAX).optional(),
  notes: optionalText("The note", EQUIPMENT_NOTES_MAX, true).optional(),
}).strict();

export const clubEquipmentUpdateSchema = z.object({
  name: name.optional(),
  quantity: quantity.optional(),
  condition: condition.optional(),
  location: optionalText("The location", EQUIPMENT_LOCATION_MAX).optional(),
  notes: optionalText("The note", EQUIPMENT_NOTES_MAX, true).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Send at least one change.");

export const clubEquipmentLendSchema = z.object({
  borrowerMemberId: id,
  quantity,
  dueDate: z.string().trim().refine(isCalendarDate, "Enter a due date."),
}).strict();

export const clubEquipmentReturnSchema = z.object({ condition }).strict();

export type ClubEquipmentCreateInput = z.infer<typeof clubEquipmentCreateSchema>;
export type ClubEquipmentUpdateInput = z.infer<typeof clubEquipmentUpdateSchema>;
export type ClubEquipmentLendInput = z.infer<typeof clubEquipmentLendSchema>;
export type ClubEquipmentReturnInput = z.infer<typeof clubEquipmentReturnSchema>;
