import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: vi.fn() }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: vi.fn() }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: vi.fn() }));

import { resolvePersonFrom } from "@/modules/account-merge/person";

/** #554 slice (b): the resolver. Synthetic data only. */

const staff = { id: "usr_1", email: "a@example.test", displayName: "A", globalRole: null };
const account = { id: "acc_1", verifiedEmail: "a@example.test", displayName: "A" };

function client(options: { link?: { id: string; attendeeAccountId: string } | null }) {
  const findUnique = vi.fn(async (args: { where: Record<string, string> }) =>
    ("id" in args.where || "attendeeAccountId" in args.where) ? (options.link ?? null) : null);
  return {
    user: { findUnique },
  } as never;
}

describe("resolvePerson (#554 slice b)", () => {
  it("a staff session resolves its linked attendee side", async () => {
    const c = client({ link: { id: "usr_1", attendeeAccountId: "acc_1" } });
    const person = await resolvePersonFrom({ staff, attendee: { account, via: "staff", sessionId: null } }, c);
    expect(person.link).toEqual({ userId: "usr_1", attendeeAccountId: "acc_1" });
    expect(person.staff).toEqual(staff);
  });

  it("never reports a staff side from an attendee session", async () => {
    const c = client({ link: { id: "usr_1", attendeeAccountId: "acc_1" } });
    const person = await resolvePersonFrom({
      staff: null,
      attendee: { account, via: "attendee", sessionId: "ses_1" },
    }, c);
    expect(person.staff).toBeNull();
    expect(person.attendeeSessionId).toBe("ses_1");
    // The link is a display hint only.
    expect(person.linkedUserId).toBe("usr_1");
    expect(person.link).toBeNull();
  });

  it("flags a staff session next to an attendee session of a different account", async () => {
    const c = client({ link: { id: "usr_1", attendeeAccountId: "acc_1" } });
    const person = await resolvePersonFrom({
      staff,
      attendee: { account: { ...account, id: "acc_other" }, via: "attendee", sessionId: "ses_2" },
    }, c);
    expect(person.consistent).toBe(false);
    expect(person.staff).toEqual(staff);
  });

  it("resolves nothing for no sessions", async () => {
    const person = await resolvePersonFrom({
      staff: null,
      attendee: { account: null, via: null, sessionId: null },
    }, client({}));
    expect(person).toMatchObject({ staff: null, attendee: null, link: null, linkedUserId: null });
  });
});
