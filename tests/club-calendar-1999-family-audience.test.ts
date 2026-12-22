import { describe, expect, it, vi } from "vitest";

/**
 * The parent and guardian audience the family reminders use (#1999): the club message tool's resolver, asked to honour
 * the club's calendar-reminder opt-out and to leave out anonymized people. A stand-in client records the query; synthetic data.
 */

vi.mock("server-only", () => ({}));

import { resolveClubMessageAudience } from "@/modules/club-messages/audience";

const NOW = new Date("2027-03-10T15:00:00.000Z");
const audience = { parents: true, staff: false, classLevels: [], staffTypes: [], unitIds: [] } as never;

function client(optOuts: Array<Record<string, unknown>> = [], suppressed: string[] = []) {
  const members = [
    { attendeeType: "YOUTH", person: { firstName: "Kid", lastName: "One", normalizedEmail: null }, contact: null, parents: [{ name: "Pat Parent", email: "pat@example.test" }, { name: "Sam Guardian", email: "sam@example.test" }] },
    { attendeeType: "UNDERAGE", person: null, contact: null, parents: [{ name: "Lee Parent", email: "lee@example.test" }, { name: "No Email", email: "" }] },
  ];
  const calls = { member: [] as unknown[], optOut: [] as unknown[] };
  return {
    calls,
    client: {
      clubRosterMember: { findMany: async (args: unknown) => { calls.member.push(args); return members; } },
      emailAnnouncementOptOut: { findMany: async (args: { where: { OR: Array<Record<string, unknown>> } }) => {
        calls.optOut.push(args);
        const scopes = args.where.OR.map((clause) => clause.scope);
        return optOuts.filter((row) => scopes.includes(row.scope as string));
      } },
      emailAddressSuppression: { findMany: async () => suppressed.map((email) => ({ normalizedEmail: email, address: email, reason: "BOUNCE" })) },
    } as never,
  };
}

describe("the parents and guardians a family reminder reaches", () => {
  it("is the active roster's youth and under-age parent contacts, one entry per address, never roster adults", async () => {
    const { client: stand, calls } = client();
    const result = await resolveClubMessageAudience(stand, "club-1", audience, NOW, { calendar: true, excludeAnonymized: true });
    expect(result.recipients.map((person) => person.email)).toEqual(["lee@example.test", "pat@example.test", "sam@example.test"]);
    const where = (calls.member[0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({ organizationId: "club-1", status: "ACTIVE", OR: [{ attendeeType: { in: ["YOUTH", "UNDERAGE"] }, parents: { some: {} } }] });
  });

  it("leaves out members whose person was anonymized, and keeps members with no person record, only when asked", async () => {
    const asked = client();
    await resolveClubMessageAudience(asked.client, "club-1", audience, NOW, { excludeAnonymized: true });
    expect((asked.calls.member[0] as { where: Record<string, unknown> }).where).toMatchObject({ AND: [{ OR: [{ personId: null }, { person: { is: { anonymizedAt: null } } }] }] });
    const plain = client();
    await resolveClubMessageAudience(plain.client, "club-1", audience, NOW);
    expect(JSON.stringify((plain.calls.member[0] as { where: unknown }).where)).not.toContain("anonymizedAt");
  });

  it("honours an opt-out of all announcements and of this club's calendar reminders, not of its messages", async () => {
    const optOuts = [
      { normalizedEmail: "pat@example.test", scope: "CLUB_CALENDAR", eventId: null, organizationId: "club-1" },
      { normalizedEmail: "lee@example.test", scope: "ALL", eventId: null, organizationId: null },
      { normalizedEmail: "sam@example.test", scope: "CLUB", eventId: null, organizationId: "club-1" },
    ];
    const calendar = await resolveClubMessageAudience(client(optOuts).client, "club-1", audience, NOW, { calendar: true });
    expect(calendar.recipients.map((person) => person.email)).toEqual(["sam@example.test"]);
    expect(calendar.skipped).toBe(2);
    // The same opt-outs for a club message: the calendar opt-out does not apply, the message opt-out does.
    const message = await resolveClubMessageAudience(client(optOuts).client, "club-1", audience, NOW);
    expect(message.recipients.map((person) => person.email)).toEqual(["pat@example.test"]);
  });

  it("leaves out an address suppressed after a bounce or complaint", async () => {
    const result = await resolveClubMessageAudience(client([], ["pat@example.test"]).client, "club-1", audience, NOW, { calendar: true });
    expect(result.recipients.map((person) => person.email)).toEqual(["lee@example.test", "sam@example.test"]);
  });
});
