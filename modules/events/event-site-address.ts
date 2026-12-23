import { z } from "zod";

/** The short name of an event website's own address (#2330). Client-safe. */

export const EVENT_SITE_ADDRESS_MAX = 63;

/** Names that mail, the server, the app or a likely subdomain of the organization already use. */
export const RESERVED_EVENT_SITE_ADDRESSES: readonly string[] = [
  "account", "accounts", "admin", "api", "app", "assets", "autoconfig", "autodiscover", "cdn", "dev", "email", "event",
  "events", "ftp", "help", "imap", "login", "mail", "mx", "ns", "ns1", "ns2", "ns3", "ns4", "pop", "pop3", "preview",
  "register", "secure", "signin", "sign-in", "smtp", "staff", "staging", "static", "status", "support", "test",
  "webmail", "www",
];

export const eventSiteAddressSchema = z.string().trim().toLowerCase()
  .max(EVENT_SITE_ADDRESS_MAX, `Keep the address name to ${EVENT_SITE_ADDRESS_MAX} characters or fewer.`)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, numbers and single hyphens, for example campmeeting.")
  .min(2, "Use at least two characters.")
  .refine((value) => !RESERVED_EVENT_SITE_ADDRESSES.includes(value), "That name is reserved. Choose another.");

/**
 * An empty address removes it. `useForLinks` says the address works, so shared and canonical links may name it.
 * `takeOver` moves a name an archived event still holds.
 */
export const eventSiteAddressInputSchema = z.object({
  address: z.union([z.literal(""), eventSiteAddressSchema]),
  useForLinks: z.boolean().optional(),
  takeOver: z.boolean().optional(),
}).strict();
