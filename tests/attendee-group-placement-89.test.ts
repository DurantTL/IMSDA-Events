import { describe, expect, it, vi } from "vitest";
import { proposeFill, settleMoves, type PlanContext, type Seat } from "@/modules/attendee-groups/placement";

const seat = (id: string, registrationId = `r_${id}`): Seat => ({ attendeeId: id, personId: id, person: id, registrationId, name: id });
const context = (over: Partial<PlanContext> = {}): PlanContext => ({
  type: { eligibleAttendeeTypeIds: [], minimumAge: null, maximumAge: null, capacityHardLimit: true, keepRegistrationsTogether: false },
  groups: [{ id: "one", name: "One", capacity: 2 }, { id: "two", name: "Two", capacity: 3 }],
  members: [], held: [], rules: [], facts: new Map(), ...over,
});
const placed = (moves: Array<{ attendeeId: string; groupId: string }>) => Object.fromEntries(moves.map((move) => [move.attendeeId, move.groupId]));

describe("filling groups", () => {
  it("never goes over capacity, also when advisory, and says who is left", () => {
    const type = { ...context().type, capacityHardLimit: false };
    const result = proposeFill(context({ type }), ["a", "b", "c", "d", "e", "f"].map((id) => seat(id)));
    expect(result.moves).toHaveLength(5);
    expect(result.moves.filter((move) => move.groupId === "one")).toHaveLength(2);
    expect(result.unplaced.map((row) => row.reason)).toEqual(["No group they can go in has room for them."]);
  });

  it("keeps a registration and a keep-together pair together, and a keep-apart pair apart", () => {
    const result = proposeFill(context({
      type: { ...context().type, keepRegistrationsTogether: true },
      rules: [{ id: "t", kind: "KEEP_TOGETHER", a: "a", b: "c" }, { id: "p", kind: "KEEP_APART", a: "a", b: "d" }],
    }), [seat("a", "family"), seat("b", "family"), seat("c"), seat("d")]);
    const where = placed(result.moves);
    expect([where.a, where.b, where.c]).toEqual(["two", "two", "two"]);
    expect(where.d).toBe("one");
  });

  it("goes where a partner already is, or leaves them out when there is no room", () => {
    const rules = [{ id: "t", kind: "KEEP_TOGETHER" as const, a: "a", b: "z" }];
    const members = [{ ...seat("z"), groupId: "one" }];
    expect(placed(proposeFill(context({ rules, members }), [seat("a")]).moves)).toEqual({ a: "one" });
    const full = [...members, { ...seat("y"), groupId: "one" }];
    const result = proposeFill(context({ rules, members: full }), [seat("a")]);
    expect(result.moves).toEqual([]);
    expect(result.unplaced).toHaveLength(1);
  });

  it("counts a place held by someone not counted now for keep-apart", () => {
    const result = proposeFill(context({
      groups: [{ id: "one", name: "One", capacity: 2 }],
      held: [{ ...seat("z"), groupId: "one" }], rules: [{ id: "p", kind: "KEEP_APART", a: "a", b: "z" }],
    }), [seat("a")]);
    expect(result.moves).toEqual([]);
    expect(result.unplaced[0]!.reason).toContain("keep-apart");
  });

  it("leaves out people who are not eligible", () => {
    const result = proposeFill(context({
      type: { ...context().type, minimumAge: 10 },
      facts: new Map([["a", { attendeeTypeDefinitionId: null, age: 12 }], ["b", { attendeeTypeDefinitionId: null, age: 6 }]]),
    }), [seat("a"), seat("b")]);
    expect(result.moves.map((move) => move.attendeeId)).toEqual(["a"]);
    expect(result.unplaced[0]!.reason).toContain("age");
  });
});

describe("filling with preferences", () => {
  const like = (a: string, b: string) => ({ id: `${a}${b}`, kind: "WOULD_LIKE" as const, a, b });
  const groups = [{ id: "one", name: "One", capacity: 2 }, { id: "two", name: "Two", capacity: 3 }];

  it("joins someone already placed, and keeps a pair being placed together", () => {
    const members = [{ ...seat("z"), groupId: "one" }];
    expect(placed(proposeFill(context({ groups, members, rules: [like("a", "z")] }), [seat("a")]).moves)).toEqual({ a: "one" });
    const together = placed(proposeFill(context({ groups, rules: [like("a", "d")] }), ["a", "b", "c", "d"].map((id) => seat(id))).moves);
    expect(together.a).toBe(together.d);
  });

  it("keeps free places for a group's waiting list, and leaves those waiting to staff", () => {
    const reserved = new Map([["two", 2]]);
    const waiting = new Map([["w", "Kept."]]);
    const result = proposeFill(context({ groups, reserved, waiting }), ["a", "b", "c", "d", "w"].map((id) => seat(id)));
    expect(result.moves.filter((move) => move.groupId === "two")).toHaveLength(1);
    expect(result.moves).toHaveLength(3);
    expect(result.unplaced.find((row) => row.seat.attendeeId === "w")!.reason).toBe("Kept.");
  });

  it("does not follow a wish to a place held on a cancelled registration", () => {
    const held = [{ ...seat("z"), groupId: "one" }];
    expect(placed(proposeFill(context({ groups, held, rules: [like("a", "z")] }), [seat("a")]).moves)).toEqual({ a: "two" });
  });

  it("never outranks a hard rule or costs anyone a place", () => {
    const members = [{ ...seat("z"), groupId: "one" }];
    const rules = [like("a", "z"), { id: "p", kind: "KEEP_APART" as const, a: "a", b: "z" }];
    expect(placed(proposeFill(context({ groups, members, rules }), [seat("a")]).moves)).toEqual({ a: "two" });
    const type = { ...context().type, keepRegistrationsTogether: true };
    const pool = [seat("a", "x"), seat("b", "x"), seat("c", "y"), seat("d", "y"), seat("d2", "y")];
    const result = proposeFill(context({ type, groups, rules: [like("a", "c")] }), pool);
    expect(result.moves).toHaveLength(5);
  });
});

describe("large fills", () => {
  it("cuts on whole clusters and says how many are left", () => {
    const type = { ...context().type, keepRegistrationsTogether: true };
    const result = proposeFill(context({ type, groups: [{ id: "one", name: "One", capacity: 100 }] }), [seat("a", "x"), seat("b", "x"), seat("c", "y"), seat("d", "y")], 3);
    expect(result.moves).toHaveLength(2);
    expect(result.remaining).toBe(2);
    expect(result.unplaced).toEqual([]);
  });

  it("proposes for thousands of people without stalling", () => {
    const groups = Array.from({ length: 200 }, (_, index) => ({ id: `g${index}`, name: `G${index}`, capacity: 15 }));
    const pool = Array.from({ length: 2500 }, (_, index) => seat(`p${index}`, `r${Math.floor(index / 3)}`));
    const rules = Array.from({ length: 100 }, (_, index) => ({ id: `k${index}`, kind: "KEEP_APART" as const, a: `p${index * 3}`, b: `p${index * 3 + 3}` }));
    const started = performance.now();
    const result = proposeFill(context({ type: { ...context().type, keepRegistrationsTogether: true }, groups, rules }), pool, 1000);
    expect(performance.now() - started).toBeLessThan(5000);
    expect(result.moves.length).toBeGreaterThan(900);
    expect(result.moves.length + result.remaining + result.unplaced.length).toBe(2500);
  });
});

describe("checking a set of moves", () => {
  it("lets two people swap full groups", () => {
    const groups = [{ id: "one", name: "One", capacity: 1 }, { id: "two", name: "Two", capacity: 1 }];
    const members = [{ ...seat("a"), groupId: "one" }, { ...seat("b"), groupId: "two" }];
    const result = settleMoves(context({ groups, members }), [{ ...seat("a"), groupId: "two" }, { ...seat("b"), groupId: "one" }]);
    expect(result.refused).toEqual([]);
  });

  it("refuses what a refused move made room for", () => {
    const groups = [{ id: "one", name: "One", capacity: 1 }, { id: "two", name: "Two", capacity: 1 }];
    const members = [{ ...seat("a"), groupId: "one" }, { ...seat("b"), groupId: "two" }];
    const result = settleMoves(context({ groups, members }), [{ ...seat("a"), groupId: "two" }, { ...seat("c"), groupId: "one" }]);
    expect(result.accepted).toEqual([]);
    expect(result.refused).toHaveLength(2);
  });

  it("refuses a split pair and a kept-apart pair", () => {
    const together = [{ id: "t", kind: "KEEP_TOGETHER" as const, a: "a", b: "b" }];
    expect(settleMoves(context({ rules: together }), [{ ...seat("a"), groupId: "one" }, { ...seat("b"), groupId: "two" }]).accepted).toEqual([]);
    const apart = [{ id: "p", kind: "KEEP_APART" as const, a: "a", b: "b" }];
    const result = settleMoves(context({ rules: apart }), [{ ...seat("a"), groupId: "one" }, { ...seat("b"), groupId: "one" }]);
    expect(result.accepted.map((move) => move.attendeeId)).toEqual(["a"]);
    expect(result.refused[0]!.reason).toContain("kept apart from a");
  });
});

const access = vi.hoisted(() => ({ requireAttendeeGroupsAccess: vi.fn() }));
const bulk = vi.hoisted(() => ({ previewFill: vi.fn(), previewImport: vi.fn(), applyMoves: vi.fn(), placeRegistration: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/attendee-groups/api", async () => {
  const { AccessDeniedError } = await import("@/modules/access/authorization");
  return {
    requireAttendeeGroupsAccess: access.requireAttendeeGroupsAccess,
    jsonNoStore: (body: unknown, status = 200) => Response.json(body, { status }),
    attendeeGroupsApiError: (error: unknown) => Response.json({}, { status: error instanceof AccessDeniedError ? error.status : 400 }),
  };
});
vi.mock("@/modules/attendee-groups/bulk", () => bulk);
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));

describe("routes", () => {
  it("check permission before anything is read or written", async () => {
    const { AccessDeniedError } = await import("@/modules/access/authorization");
    access.requireAttendeeGroupsAccess.mockRejectedValue(new AccessDeniedError("No.", 403, "PERMISSION_DENIED"));
    const fill = await import("@/app/api/events/[eventId]/attendee-groups/types/[typeId]/fill/route");
    const preview = await import("@/app/api/events/[eventId]/attendee-groups/types/[typeId]/import/route");
    const apply = await import("@/app/api/events/[eventId]/attendee-groups/types/[typeId]/apply/route");
    const household = await import("@/app/api/events/[eventId]/attendee-groups/groups/[groupId]/registrations/route");
    const params = { params: Promise.resolve({ eventId: "e", typeId: "t", groupId: "g" }) };
    const post = () => new Request("http://localhost", { method: "POST", body: "{}" });
    for (const response of [await fill.GET(new Request("http://localhost"), params), await preview.POST(post(), params), await apply.POST(post(), params), await household.POST(post(), params)]) {
      expect(response.status).toBe(403);
    }
    for (const call of Object.values(bulk)) expect(call).not.toHaveBeenCalled();
  });
});
