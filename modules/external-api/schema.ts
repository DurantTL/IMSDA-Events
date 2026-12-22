import { z } from "zod";
import {
  API_KEY_MAX_EVENTS,
  API_KEY_MAX_LIFETIME_DAYS,
  API_KEY_MAX_OVERLAP_HOURS,
  API_KEY_PARTNER_NAME_MAX,
  apiCapabilities,
} from "@/modules/external-api/capabilities";

const lifetimeDays = z
  .number({ message: "Enter how many days the key should last." })
  .int("Enter a whole number of days.")
  .min(1, "A key lasts at least 1 day.")
  .max(API_KEY_MAX_LIFETIME_DAYS, `A key can last at most ${API_KEY_MAX_LIFETIME_DAYS} days.`);

export const createApiKeySchema = z
  .object({
    partnerName: z
      .string()
      .trim()
      .min(2, "Enter the partner's name.")
      .max(API_KEY_PARTNER_NAME_MAX, "That partner name is too long."),
    eventIds: z
      .array(z.string().min(1).max(100))
      .min(1, "Choose at least one event.")
      .max(API_KEY_MAX_EVENTS, `Choose at most ${API_KEY_MAX_EVENTS} events.`),
    capabilities: z
      .array(z.enum(apiCapabilities, { message: "That is not something a key can be allowed to do." }))
      .min(1, "Choose at least one thing the key may do."),
    lifetimeDays,
  })
  .strict();

export const rotateApiKeySchema = z
  .object({
    lifetimeDays,
    overlapHours: z
      .number({ message: "Enter how many hours the old key should keep working." })
      .int("Enter a whole number of hours.")
      .min(0, "Hours cannot be less than 0.")
      .max(API_KEY_MAX_OVERLAP_HOURS, `The old key can keep working at most ${API_KEY_MAX_OVERLAP_HOURS} hours.`),
  })
  .strict();

export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;
export type RotateApiKeyInput = z.infer<typeof rotateApiKeySchema>;
