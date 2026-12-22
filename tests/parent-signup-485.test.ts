/**
 * Parent sign-up with director approval (#485): who may manage it, what a parent can answer, how a sign-up is
 * classified against the roster and which changes need approval again. Seats, billing, the key and the override run
 * against a real database in `npm run test:parent-signup`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registrationFormDefinitionSchema } from "@/modules/forms/definition";
import {
  classifySubmission,
  directorDecisionSchema,
  invitationSubmissionSchema,
  mergeClassChoices,
  withoutBlanks,
  isContactField,
  normalizeRegistrationKey,
  parentFields,
  staffOverrideSchema,
} from "@/modules/parent-signups/domain";
import { invitationExpiry } from "@/modules/parent-signups/invitations";

const mocks = vi.hoisted(() => ({
  role: "DIRECTOR",
  setParentIntake: vi.fn(async () => ({ enabled: false })),
  decideSubmission: vi.fn(async () => ({ ok: true })),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/club-rosters/access", () => ({
  actorAttribution: () => ({ accountId: "account-1" }),
  requireRosterAccess: async () => ({ club: { role: mocks.role }, actor: { kind: "ATTENDEE" } }),
}));
vi.mock("@/modules/club-registrations/event-gate", () => ({ rejectGuestClubOtherEvent: async () => null }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/parent-signups/intake", () => ({ setParentIntake: mocks.setParentIntake }));
vi.mock("@/modules/parent-signups/review", () => ({ decideSubmission: mocks.decideSubmission }));

const context = { params: Promise.resolve({ organizationId: "club-1", eventId: "event-1", submissionId: "signup-1" }) };
const post = (body: unknown) => new Request("http://localhost/api", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  mocks.role = "DIRECTOR";
  mocks.setParentIntake.mockClear();
  mocks.decideSubmission.mockClear();
});

describe("only the director manages parent sign-up", () => {
  it.each(["DEPUTY", "REGISTRAR"])("refuses a %s turning it on or deciding", async (role) => {
    mocks.role = role;
    const intake = await import("@/app/api/attendee/clubs/[organizationId]/events/[eventId]/parent-signups/route");
    const decide = await import("@/app/api/attendee/clubs/[organizationId]/events/[eventId]/parent-signups/[submissionId]/route");
    expect((await intake.POST(post({ action: "ENABLE" }), context)).status).toBe(403);
    expect((await decide.POST(post({ decision: "APPROVE", revision: 1 }), context)).status).toBe(403);
    expect(mocks.setParentIntake).not.toHaveBeenCalled();
    expect(mocks.decideSubmission).not.toHaveBeenCalled();
  });

  it("lets the director turn it on and decide for their own club", async () => {
    const intake = await import("@/app/api/attendee/clubs/[organizationId]/events/[eventId]/parent-signups/route");
    const decide = await import("@/app/api/attendee/clubs/[organizationId]/events/[eventId]/parent-signups/[submissionId]/route");
    expect((await intake.POST(post({ action: "ENABLE" }), context)).status).toBe(200);
    expect(mocks.setParentIntake).toHaveBeenCalledWith("club-1", "event-1", { accountId: "account-1" }, "ENABLE");
    expect((await decide.POST(post({ decision: "DECLINE", revision: 1 }), context)).status).toBe(200);
    expect(mocks.decideSubmission).toHaveBeenCalledWith(
      { eventId: "event-1", organizationId: "club-1" }, "signup-1",
      { decision: "DECLINE", revision: 1, reason: "" }, { kind: "DIRECTOR", actor: { accountId: "account-1" } },
    );
  });
});

describe("requests", () => {
  it("requires a reason for a staff override, not for a director", () => {
    expect(directorDecisionSchema.safeParse({ decision: "DECLINE", revision: 1 }).success).toBe(true);
    expect(staffOverrideSchema.safeParse({ decision: "DECLINE", revision: 1, reason: "  " }).success).toBe(false);
    expect(staffOverrideSchema.safeParse({ decision: "DECLINE", revision: 1, reason: "Synthetic reason" }).success).toBe(true);
  });

  it("reads a typed key regardless of case, spaces and dashes", () => {
    expect(normalizeRegistrationKey(" abcd-efgh ")).toBe("ABCDEFGH");
  });
});

const field = (id: string, key: string, type: string, scope = "ATTENDEE", required = false) => ({ id, key, label: id, helpText: "", type, scope, required, options: [] });
const definition = registrationFormDefinitionSchema.parse({
  title: "Synthetic", description: "", confirmationMessage: "Done.",
  attendeeRoster: { enabled: true, minAttendees: 1, maxAttendees: 10, attendeeLabel: "Member", addButtonLabel: "Add" },
  sections: [
    { id: "contact", title: "Contact", description: "", fields: [field("contact_email", "email", "EMAIL", "REGISTRATION")] },
    { id: "person", title: "Person", description: "", fields: [
      field("first", "first_name", "TEXT", "ATTENDEE", true), field("last", "last_name", "TEXT", "ATTENDEE", true), field("age", "attendee_age", "NUMBER"),
      field("shirt", "shirt_note", "TEXT"), field("phone", "child_phone", "PHONE"), field("total", "fee_total", "CALCULATED"),
    ] },
  ],
});

describe("what a parent is asked", () => {
  it("leaves out the registration's own questions, identity and worked-out fields", () => {
    expect(parentFields(definition).map((entry) => entry.key)).toEqual(["shirt_note", "child_phone"]);
  });

  it("treats only free phone, email and address answers as contact details", () => {
    const [shirt, phone] = parentFields(definition);
    expect(isContactField(shirt!)).toBe(false);
    expect(isContactField(phone!)).toBe(true);
    expect(isContactField({ ...phone!, priceCents: 100 })).toBe(false);
  });
});

describe("how a sign-up reads against the roster", () => {
  const member = { firstName: "Sam", lastName: "Sample", birthDate: "2015-01-02", gender: "MALE" };
  const proposed = { firstName: "sam", lastName: "Sample", birthDate: "2015-01-02", gender: "MALE", answers: { shirt_note: "Small" }, classOfferingIds: ["class-b"] };
  const fields = parentFields(definition);
  const classNames = new Map([["class-a", "Knots"], ["class-b", "Birds"]]);

  it("is a new person when nobody matches", () => {
    expect(classifySubmission({ member: null, proposed, registered: null, fields, classNames }).kind).toBe("NEW");
  });

  it("is verification only when nothing differs", () => {
    const result = classifySubmission({ member, proposed, registered: { answers: { shirt_note: "Small" }, classOfferingIds: ["class-b"] }, fields, classNames });
    expect(result).toEqual({ kind: "VERIFICATION", differences: [] });
  });

  it("lists each changed field and class", () => {
    const result = classifySubmission({
      member: { ...member, birthDate: "2015-02-01" }, proposed,
      registered: { answers: { shirt_note: "Medium" }, classOfferingIds: ["class-a"] }, fields, classNames,
    });
    expect(result.kind).toBe("UPDATE");
    expect(result.differences).toEqual([
      { label: "Birth date", current: "2015-02-01", proposed: "2015-01-02" },
      { label: "shirt", current: "Medium", proposed: "Small" },
      { label: "Classes", current: "Knots", proposed: "Birds" },
    ]);
  });
});

describe("completion invitations", () => {
  const valid = { parentName: "Pat Sample", parentEmail: "pat@example.test", parentPhone: "(515) 555-0100", relationship: "Mother", guardian: true };

  it("drops any child, event or club identifier a caller adds", () => {
    const parsed = invitationSubmissionSchema.parse({ ...valid, rosterMemberId: "other-child", eventId: "other-event", organizationId: "other-club", childFirstName: "Other", gender: "MALE" });
    for (const key of ["rosterMemberId", "eventId", "organizationId", "childFirstName", "gender"]) expect(parsed).not.toHaveProperty(key);
  });

  it("requires the parent or guardian tick and a relationship", () => {
    expect(invitationSubmissionSchema.safeParse({ ...valid, guardian: false }).success).toBe(false);
    expect(invitationSubmissionSchema.safeParse({ ...valid, relationship: "" }).success).toBe(false);
  });

  it("never lets a blank answer replace one on file", () => {
    expect(withoutBlanks({ shirt_note: "", box: false, other: [], kept: "Small" })).toEqual({ kept: "Small" });
  });

  it("keeps a class in a session the parent left blank, and lets them take back their own", () => {
    const session = (id: string) => id.split("-")[0]!;
    expect(mergeClassChoices(["pm-b"], ["am-a", "pm-a"], [], session)).toEqual(["pm-b", "am-a"]);
    expect(mergeClassChoices([], ["am-a"], ["am-a"], session)).toEqual([]);
    expect(mergeClassChoices(["ALL-x"], ["am-a"], [], session)).toEqual(["ALL-x"]);
  });

  it("expires after fourteen days, or at the end of the closing day if that is sooner", () => {
    const now = new Date("2026-10-05T15:00:00Z");
    expect(invitationExpiry(now, null, "America/Chicago").toISOString()).toBe("2026-10-19T15:00:00.000Z");
    const early = invitationExpiry(now, "2026-10-07", "America/Chicago");
    expect(early.getTime()).toBeGreaterThanOrEqual(Date.parse("2026-10-08T04:59:59Z"));
    expect(early.getTime()).toBeLessThan(Date.parse("2026-10-08T05:00:00Z"));
  });

  it.each(["DEPUTY", "REGISTRAR"])("refuses a %s making or cancelling a link", async (role) => {
    mocks.role = role;
    const create = await import("@/app/api/attendee/clubs/[organizationId]/events/[eventId]/parent-invitations/route");
    const revoke = await import("@/app/api/attendee/clubs/[organizationId]/events/[eventId]/parent-invitations/[invitationId]/route");
    const params = { params: Promise.resolve({ organizationId: "club-1", eventId: "event-1", invitationId: "invite-1" }) };
    expect((await create.POST(post({ rosterMemberId: "member-1" }), params)).status).toBe(403);
    expect((await revoke.DELETE(post({}), params)).status).toBe(403);
  });
});
