import type { Prisma } from "@prisma/client";

/**
 * The shared rules for which delivery problems count, pure.
 *
 * A bounce or spam mark is something to follow up with the person, not a fault in the app. An address that can only be a
 * test never counts, and a sudden burst of bounces is still warned about.
 */

/** This many bounced or spam-marked messages within the window is a spike and is warned about. */
export const BOUNCE_SPIKE_THRESHOLD = 10;
export const BOUNCE_SPIKE_WINDOW_HOURS = 24;

/** Provider delivery statuses that are about the recipient, not the app. */
export const RECIPIENT_PROBLEM_STATUSES = ["BOUNCED", "COMPLAINED"] as const;

/** Domains nobody real has: reserved example domains and the providers' own simulators. Subdomains count too. */
const TEST_DOMAINS = [
  "example.com",
  "example.net",
  "example.org",
  "simulator.amazonses.com",
  "resend.dev",
] as const;

/** Reserved top-level names (RFC 2606 and RFC 6761). */
const TEST_TOP_LEVEL_DOMAINS = ["test", "example", "invalid", "localhost"] as const;

const TEST_SUFFIXES: readonly string[] = [
  ...TEST_DOMAINS.flatMap((domain) => [`@${domain}`, `.${domain}`]),
  ...TEST_TOP_LEVEL_DOMAINS.map((name) => `.${name}`),
  "@localhost",
];

export function isTestAddress(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  return TEST_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

/** Leaves test addresses out of a query on the given address column. */
export function notTestRecipientWhere(): Prisma.MessageOutboxWhereInput {
  return { NOT: { OR: TEST_SUFFIXES.map((suffix) => ({ recipientEmail: { endsWith: suffix, mode: "insensitive" as const } })) } };
}

/** The same, for the do-not-send list, whose addresses are stored lower-cased. */
export function notTestSuppressionWhere(): Prisma.EmailAddressSuppressionWhereInput {
  return { NOT: { OR: TEST_SUFFIXES.map((suffix) => ({ normalizedEmail: { endsWith: suffix } })) } };
}

/** Everything but a bounce. A null status is kept, which a plain `not` would drop. */
export function notBouncedWhere(): Prisma.MessageOutboxWhereInput {
  return { OR: [{ providerDeliveryStatus: null }, { providerDeliveryStatus: { not: "BOUNCED" } }] };
}
