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
  isContactField,
  normalizeRegistrationKey,
  parentFields,
  staffOverrideSchema,
} from "@/modules/parent-signups/domain";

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
