import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentAttendee: vi.fn(),
  attendeeSignInStepPending: vi.fn(),
  getCurrentSession: vi.fn(),
  requirePermission: vi.fn(),
  rateLimit: vi.fn(),
  uploadEventPhoto: vi.fn(),
  attendeePhotoFile: vi.fn(),
  requestEventPhotoTakedown: vi.fn(),
  deleteOwnEventPhoto: vi.fn(),
  staffEventPhotoFile: vi.fn(),
  approveEventPhoto: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({ attendeeSignInStepPending: mocks.attendeeSignInStepPending }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/access/authorization", async () => {
  const actual = await vi.importActual<typeof import("@/modules/access/authorization")>("@/modules/access/authorization");
  return { ...actual, requirePermission: mocks.requirePermission };
});
vi.mock("@/modules/access/request-security", () => ({
  rejectCrossOriginRequest: (request: Request) => (request.headers.get("origin") === "https://events.example.test" ? null : new Response(null, { status: 403 })),
}));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: vi.fn() }));
vi.mock("@/modules/rate-limit/service", () => ({ checkAttendeeEventPhotoRateLimit: mocks.rateLimit }));
vi.mock("@/modules/event-photos/repository", () => ({
  uploadEventPhoto: mocks.uploadEventPhoto,
  attendeePhotoFile: mocks.attendeePhotoFile,
  requestEventPhotoTakedown: mocks.requestEventPhotoTakedown,
  deleteOwnEventPhoto: mocks.deleteOwnEventPhoto,
  staffEventPhotoFile: mocks.staffEventPhotoFile,
  approveEventPhoto: mocks.approveEventPhoto,
  rejectEventPhoto: vi.fn(),
  removeEventPhoto: vi.fn(),
  dismissEventPhotoTakedown: vi.fn(),
}));

import { POST as upload } from "@/app/api/attendee/events/[eventId]/photos/route";
import { DELETE as remove } from "@/app/api/attendee/events/[eventId]/photos/[photoId]/route";
import { GET as attendeeFile } from "@/app/api/attendee/events/[eventId]/photos/[photoId]/file/route";
import { POST as takedown } from "@/app/api/attendee/events/[eventId]/photos/[photoId]/takedown/route";
import { PATCH as staffAction } from "@/app/api/events/[eventId]/photos/route";
import { GET as staffFile } from "@/app/api/events/[eventId]/photos/[photoId]/file/route";
import { AccessDeniedError } from "@/modules/access/authorization";
import { attendeeChildStatus } from "@/modules/event-photos/age";
import { isHolderByOwnAddress } from "@/modules/event-photos/own-address";
import { changedPhotoAnswers, eventPhotoUploadFieldsSchema, photoPermissionAnswersSchema } from "@/modules/event-photos/domain";
import { CHILD_PHOTO_PERMISSION_VERSION, childPhotoPermissionText, OWN_CHILDREN_PERMISSION_TEXT } from "@/modules/event-photos/wording";
import { defaultModuleKeys, eventModuleDefinition } from "@/modules/event-modules/catalog";

const origin = "https://events.example.test";
const context = { params: Promise.resolve({ eventId: "event-1", photoId: "photo-1" }) };
const account = { id: "account-1", verifiedEmail: "sample@example.test", displayName: "Sample Parent" };
const request = (init: RequestInit = {}) => new Request(`${origin}/api/test`, { ...init, headers: { origin, ...init.headers } });

function uploadRequest(fields: Record<string, string>, fileBytes = 10) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(fileBytes)], "sample.jpg", { type: "image/jpeg" }));
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  const built = new Request(origin, { method: "POST", body: form });
  return built.arrayBuffer().then((body) => request({
    method: "POST",
    body,
    headers: { "content-type": built.headers.get("content-type")!, "content-length": String(body.byteLength) },
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentAttendee.mockResolvedValue({ account, via: "attendee" });
  mocks.attendeeSignInStepPending.mockResolvedValue(false);
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
});

describe("event photo rules (#314)", () => {
  it("is off for every new event", () => {
    expect(eventModuleDefinition("event-photos").alwaysOn).toBe(false);
    expect(defaultModuleKeys("GENERAL")).not.toContain("event-photos");
    expect(defaultModuleKeys("CLUB")).not.toContain("event-photos");
  });

  it("keeps the owner's wording", () => {
    expect(CHILD_PHOTO_PERMISSION_VERSION).toBe(1);
    expect(childPhotoPermissionText("Avery")).toBe("Photos that include my child, Avery, may be shown to other people registered for this event. They will not be posted publicly. I can change my answer or ask for a photo to be removed at any time.");
    expect(OWN_CHILDREN_PERMISSION_TEXT).toBe("I am the parent or legal guardian of every child shown in this photo. I give permission for it to be shown to people registered for this event. I can remove it at any time.");
  });

  it("needs the adult box, a children choice, and the parent box for the uploader's own children", () => {
    expect(eventPhotoUploadFieldsSchema.safeParse({ childrenShown: "NONE" }).success).toBe(false);
    expect(eventPhotoUploadFieldsSchema.safeParse({ adultConfirmed: "yes" }).success).toBe(false);
    expect(eventPhotoUploadFieldsSchema.safeParse({ childrenShown: "OWN_ONLY", adultConfirmed: "yes" }).success).toBe(false);
    expect(eventPhotoUploadFieldsSchema.safeParse({ childrenShown: "OWN_ONLY", adultConfirmed: "yes", ownChildrenPermission: "yes" }).success).toBe(true);
    expect(eventPhotoUploadFieldsSchema.safeParse({ childrenShown: "OTHERS", adultConfirmed: "yes" }).success).toBe(true);
  });

  it("asks about children and people of unknown age, not adults", () => {
    const facts = (formResponses: Record<string, unknown>, type: { minimumAge: number | null; maximumAge: number | null } | null = null) =>
      attendeeChildStatus({ profileSnapshot: {}, formResponses, attendeeTypeDefinition: type }, "2027-06-01");
    expect(facts({ age: "9" })).toBe("CHILD");
    expect(facts({ date_of_birth: "2009-06-02" })).toBe("CHILD");
    expect(facts({ age: "18" })).toBe("ADULT");
    expect(facts({}, { minimumAge: null, maximumAge: 12 })).toBe("CHILD");
    expect(facts({}, { minimumAge: 18, maximumAge: null })).toBe("ADULT");
    expect(facts({})).toBe("UNKNOWN");
  });
});

describe("photo permission answers (#314)", () => {
  const children = [
    { attendeeId: "yes", answer: true, answerId: "answer-1" },
    { attendeeId: "no", answer: false, answerId: "answer-2" },
    { attendeeId: "unasked", answer: null, answerId: null },
  ];

  it("sends only the boxes that changed, each with the answer the page showed", () => {
    expect(changedPhotoAnswers(children, { yes: true, no: false, unasked: false })).toEqual({});
    expect(changedPhotoAnswers(children, { yes: false, no: false, unasked: true })).toEqual({
      yes: { granted: false, previousAnswerId: "answer-1" },
      unasked: { granted: true, previousAnswerId: null },
    });
  });

  it("refuses an answer that does not say what the page showed", () => {
    expect(photoPermissionAnswersSchema.safeParse({ wordingVersion: 1, answers: { child: true } }).success).toBe(false);
    expect(photoPermissionAnswersSchema.safeParse({ wordingVersion: 1, answers: { child: { granted: true } } }).success).toBe(false);
  });
});

describe("an address on an attendee's row (#314)", () => {
  const holder = [{ firstName: "Samuel", lastName: "Sample" }];
  const attendee = (firstName: string, lastName: string, email = "family@example.test") => ({
    profileSnapshot: {}, formResponses: { email }, person: { firstName, lastName, normalizedEmail: null },
  });
  const own = (row: ReturnType<typeof attendee>) => isHolderByOwnAddress(row, "family@example.test", holder);

  it("is their own when the names say they are the holder", () => {
    expect(own(attendee("Samuel", "Sample"))).toBe(true);
    expect(own(attendee("Sam", "sample"))).toBe(true);
  });

  it("is a parent's typed address otherwise, and nothing when the address differs", () => {
    expect(own(attendee("Avery", "Sample"))).toBe(false);
    expect(own(attendee("Sam", "Other"))).toBe(false);
    expect(own(attendee("Samuel", "Sample", "someone@example.test"))).toBe(false);
  });
});

describe("event photo site rules (#314)", () => {
  const read = (file: string) => readFileSync(file, "utf8");

  it("lists the rules in docs/SITE-RULES.md", () => {
    const rules = read("docs/SITE-RULES.md");
    for (const id of ["EP1", "EP2", "EP3"]) expect(rules).toContain(`\n| ${id} |`);
  });

  it("shows other attendees only approved photos with nothing open against them (EP1)", () => {
    const source = read("modules/event-photos/repository.ts");
    const visible = source.slice(source.indexOf("const visibleToAttendees"), source.indexOf("satisfies Prisma.EventPhotoWhereInput"));
    for (const condition of ['status: "APPROVED"', "recheckRequiredAt: null", "removalRequiredAt: null", 'takedowns: { none: { status: "OPEN" } }']) {
      expect(visible).toContain(condition);
    }
  });

  it("asks before a staff decision or a deletion (EP3)", () => {
    const staff = read("components/event-photo-moderation.tsx");
    expect(staff).toContain('confirmLabel="Do not approve"');
    expect(staff).toContain('confirmLabel="Remove photo"');
    expect(staff).not.toContain('onClick={() => void act({ action: "REJECT"');
    expect(read("components/attendee-event-photos.tsx")).toContain('confirmLabel="Delete photo"');
    expect(read("components/attendee-event-photos.tsx")).not.toContain("window.location.reload");
  });
});

describe("event photo routes (#314)", () => {
  it("refuses a signed-out visitor, a staff account switch and a pending second step, reading nothing", async () => {
    for (const [session, pending, status] of [
      [{ account: null, via: null }, false, 401],
      [{ account, via: "staff" }, false, 401],
      [{ account, via: "attendee" }, true, 403],
    ] as const) {
      mocks.getCurrentAttendee.mockResolvedValue(session);
      mocks.attendeeSignInStepPending.mockResolvedValue(pending);
      expect((await attendeeFile(request(), context)).status).toBe(status);
      expect((await takedown(request({ method: "POST", body: "{\"reason\":\"OTHER\"}" }), context)).status).toBe(status);
      expect((await remove(request({ method: "DELETE" }), context)).status).toBe(status);
    }
    expect(mocks.attendeePhotoFile).not.toHaveBeenCalled();
    expect(mocks.requestEventPhotoTakedown).not.toHaveBeenCalled();
    expect(mocks.deleteOwnEventPhoto).not.toHaveBeenCalled();
  });

  it("refuses another site's request before anything else", async () => {
    const foreign = new Request(`${origin}/api/test`, { method: "POST", headers: { origin: "https://elsewhere.example.test" } });
    expect((await upload(foreign, context)).status).toBe(403);
    expect((await takedown(foreign, context)).status).toBe(403);
    expect((await staffAction(foreign, context)).status).toBe(403);
    expect(mocks.getCurrentAttendee).not.toHaveBeenCalled();
    expect(mocks.requirePermission).not.toHaveBeenCalled();
  });

  it("uploads with the choices, and refuses an unstated size, an oversized body or a missing confirmation", async () => {
    mocks.uploadEventPhoto.mockResolvedValue({ id: "photo-1" });
    const ok = await upload(await uploadRequest({ childrenShown: "NONE", adultConfirmed: "yes" }), context);
    expect(ok.status).toBe(201);
    expect(mocks.uploadEventPhoto).toHaveBeenCalledWith(account, "event-1", expect.objectContaining({ childrenShown: "NONE", caption: "" }), expect.any(Uint8Array));
    mocks.uploadEventPhoto.mockClear();
    expect((await upload(request({ method: "POST" }), context)).status).toBe(411);
    expect((await upload(request({ method: "POST", headers: { "content-length": String(11 * 1024 * 1024) } }), context)).status).toBe(413);
    expect((await upload(await uploadRequest({ childrenShown: "NONE" }), context)).status).toBe(400);
    expect(mocks.uploadEventPhoto).not.toHaveBeenCalled();
  });

  it("stops at the rate limit without reading the file", async () => {
    mocks.rateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    expect((await upload(await uploadRequest({ childrenShown: "NONE", adultConfirmed: "yes" }), context)).status).toBe(429);
    expect(mocks.uploadEventPhoto).not.toHaveBeenCalled();
  });

  it("needs MANAGE_COMMUNICATIONS for the staff queue and files", async () => {
    mocks.requirePermission.mockRejectedValue(new AccessDeniedError("No.", 403, "PERMISSION_DENIED"));
    const approve = request({ method: "PATCH", body: JSON.stringify({ action: "APPROVE", photoId: "photo-1", withdrawalsSeen: 0 }) });
    expect((await staffAction(approve, context)).status).toBe(403);
    expect((await staffFile(request(), context)).status).toBe(403);
    expect(mocks.requirePermission).toHaveBeenCalledWith(undefined, "event-1", "MANAGE_COMMUNICATIONS", expect.any(Function));
    expect(mocks.approveEventPhoto).not.toHaveBeenCalled();
    expect(mocks.staffEventPhotoFile).not.toHaveBeenCalled();
  });
});
