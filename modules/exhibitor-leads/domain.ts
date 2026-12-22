import { z } from "zod";
/** The longest email address the app accepts. */
const EMAIL_MAX = 254;
import { toCsv } from "@/modules/reporting/csv";

/** Exhibitor lead capture (#87): pure rules shared by the pages, the routes and the tests. */

export const EXHIBITOR_MODULE_KEY = "exhibitor-leads" as const;
export const EXHIBITOR_NAME_MAX = 120;
export const EXHIBITOR_CONTACTS_MAX = 10;
export const LEAD_PHONE_MAX = 40;
export const LEAD_CHURCH_MAX = 120;
export const FOLLOW_UP_NOTE_MAX = 500;

export const followUpStatuses = ["NEW", "CONTACTED", "DONE"] as const;
export type FollowUpStatus = (typeof followUpStatuses)[number];
export const followUpLabels: Record<FollowUpStatus, string> = { NEW: "New", CONTACTED: "Contacted", DONE: "Done" };

/** The one refusal for "not registered", "not matched", "a minor" and "age unknown": it says nothing about anyone's age. */
export const SHARE_REFUSED_MESSAGE = "Sharing a contact card is only for adults registered for this event under their own name and email. You can still chat with the exhibitor at the booth.";
export const BOOTH_UNAVAILABLE_MESSAGE = "This booth link isn't available. Ask the exhibitor or the event team.";

const email = z.string().trim().toLowerCase().max(EMAIL_MAX).pipe(z.email("Enter a valid email address."));

export const exhibitorInputSchema = z.object({
  name: z.string().trim().min(2, "Enter the exhibitor's name.").max(EXHIBITOR_NAME_MAX),
  contactEmails: z.array(email).max(EXHIBITOR_CONTACTS_MAX, `List at most ${EXHIBITOR_CONTACTS_MAX} emails.`).transform((list) => [...new Set(list)]),
}).strict();

export const exhibitorUpdateSchema = exhibitorInputSchema.partial().extend({
  isActive: z.boolean().optional(),
  linkActive: z.boolean().optional(),
  newLink: z.literal(true).optional(),
}).strict();

export const boothTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32,64}$/);

export const shareInputSchema = z.object({
  token: boothTokenSchema,
  phone: z.string().trim().max(LEAD_PHONE_MAX).default(""),
  church: z.string().trim().max(LEAD_CHURCH_MAX).default(""),
  /** The person ticked "share": without it nothing is stored. */
  confirm: z.literal(true),
}).strict();

export const withdrawInputSchema = z.object({ leadId: z.string().min(1).max(60) }).strict();

export const followUpInputSchema = z.object({
  leadId: z.string().min(1).max(60),
  status: z.enum(followUpStatuses),
  note: z.string().trim().max(FOLLOW_UP_NOTE_MAX, `Keep the note to ${FOLLOW_UP_NOTE_MAX} characters.`),
}).strict();

export type LeadExportRow = {
  exhibitor: string;
  event: string;
  name: string;
  email: string;
  phone: string;
  church: string;
  sharedOn: string;
  status: FollowUpStatus;
  note: string;
};

/** Every cell is quoted and formula-guarded by the shared CSV writer. */
export function leadsCsv(rows: readonly LeadExportRow[]) {
  return toCsv([
    ["Exhibitor", "Event", "Name", "Email", "Phone", "Church", "Shared on", "Follow-up", "Note"],
    ...rows.map((row) => [row.exhibitor, row.event, row.name, row.email, row.phone, row.church, row.sharedOn, followUpLabels[row.status], row.note]),
  ]);
}
