import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { resolveClubMessageAudience } from "@/modules/club-messages/audience";

/** The audience's group counts (#2190, step 5): who is a parent and who is staff, with the same left-out rules. Synthetic data. */
const member = (attendeeType: string, extra: Record<string, unknown>) => ({ attendeeType, person: null, contact: null, parents: [], ...extra });
const client = (members: unknown[], suppressed: string[] = []) => ({
  clubRosterMember: { findMany: vi.fn(async () => members) },
  emailAnnouncementOptOut: { findMany: vi.fn(async () => []) },
  emailAddressSuppression: { findMany: vi.fn(async () => suppressed.map((normalizedEmail) => ({ normalizedEmail, address: normalizedEmail }))) },
}) as never;

describe("resolveClubMessageAudience group counts", () => {
  it("counts parents and staff separately, one address once, and drops a suppressed address", async () => {
    const members = [
      member("YOUTH", { parents: [{ name: "Pat One", email: "pat@example.test" }, { name: "Sam Two", email: "sam@example.test" }] }),
      member("YOUTH", { parents: [{ name: "Pat One", email: "pat@example.test" }] }),
      member("STAFF", { person: { firstName: "Alex", lastName: "Lead", normalizedEmail: "alex@example.test" } }),
      member("STAFF", { person: { firstName: "Bo", lastName: "Gone", normalizedEmail: "gone@example.test" } }),
    ];
    const result = await resolveClubMessageAudience(client(members, ["gone@example.test"]), "club-1", { parents: true, staff: true, classLevels: [], staffTypes: [], unitIds: [] }, new Date("2026-12-15T12:00:00Z"));
    expect(result.recipients.map((r) => r.email)).toEqual(["alex@example.test", "pat@example.test", "sam@example.test"]);
    expect(result.groups).toEqual({ parents: 2, staff: 1 });
    expect(result.skipped).toBe(1);
  });

  it("has zero groups for an empty choice", async () => {
    const result = await resolveClubMessageAudience(client([]), "club-1", { parents: false, staff: false, classLevels: [], staffTypes: [], unitIds: [] }, new Date());
    expect(result).toEqual({ recipients: [], skipped: 0, skippedEmails: [], parentEmails: [], groups: { parents: 0, staff: 0 } });
  });
});
