import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  getCurrentAttendee: vi.fn(),
  attendeeSignInStepPending: vi.fn(),
  getCurrentSession: vi.fn(),
  saveOwnAccountPhoto: vi.fn(),
  removeOwnAccountPhoto: vi.fn(),
  removeLinkedRosterPhotoByAccount: vi.fn(),
  saveRosterMemberPhoto: vi.fn(),
  removeRosterMemberPhotoByDirector: vi.fn(),
  removeMemberPhotoByStaff: vi.fn(),
  findMemberPhotoFile: vi.fn(),
  canViewMemberPhoto: vi.fn(),
  eventAssetResponse: vi.fn(),
  requireRosterAccess: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: dependencies.getCurrentAttendee }));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({ attendeeSignInStepPending: dependencies.attendeeSignInStepPending }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: dependencies.getCurrentSession }));
vi.mock("@/modules/events/asset-response", () => ({ eventAssetResponse: dependencies.eventAssetResponse }));
vi.mock("@/modules/club-rosters/access", () => ({ requireRosterAccess: dependencies.requireRosterAccess }));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    attendeeAccount: { findUnique: vi.fn(async () => ({ displayName: "Dana Director" })) },
    user: { findUnique: vi.fn(async () => ({ displayName: "Staff Actor" })) },
  }),
}));
vi.mock("@/modules/profile-photos/member-photo-viewing", () => ({ canViewMemberPhoto: dependencies.canViewMemberPhoto }));
vi.mock("@/modules/profile-photos/member-photos", async () => {
  class MemberPhotoError extends Error {
    constructor(public readonly code: string, message: string) { super(message); }
  }
  return {
    MemberPhotoError,
    saveOwnAccountPhoto: dependencies.saveOwnAccountPhoto,
    removeOwnAccountPhoto: dependencies.removeOwnAccountPhoto,
    removeLinkedRosterPhotoByAccount: dependencies.removeLinkedRosterPhotoByAccount,
    saveRosterMemberPhoto: dependencies.saveRosterMemberPhoto,
    removeRosterMemberPhotoByDirector: dependencies.removeRosterMemberPhotoByDirector,
    removeMemberPhotoByStaff: dependencies.removeMemberPhotoByStaff,
    findMemberPhotoFile: dependencies.findMemberPhotoFile,
  };
});

import { DELETE as deleteOwn, POST as uploadOwn } from "@/app/api/attendee/profile/photo/route";
import { DELETE as deleteByStaff, GET as getPhoto } from "@/app/api/member-photos/[kind]/[id]/route";
import { DELETE as deleteLinked } from "@/app/api/attendee/profile/member-photos/[memberId]/route";
import { POST as directorUpload } from "@/app/api/attendee/clubs/[organizationId]/roster/[memberId]/photo/route";
import { CLUB_MEMBER_PHOTO_CONSENT_VERSION } from "@/modules/profile-photos/member-photo-domain";
import { MemberPhotoError } from "@/modules/profile-photos/member-photos";

const origin = "https://events.imsda.test";
const upload = (url: string, fields: Record<string, string> = {}) => {
  const body = new FormData();
  body.append("file", new Blob([new Uint8Array([1, 2, 3])]), "photo.jpg");
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  return new Request(`${origin}${url}`, { method: "POST", headers: { origin, "content-length": "1000" }, body });
};
const photoParams = (kind: string, id: string) => ({ params: Promise.resolve({ kind, id }) });
const clubParams = { params: Promise.resolve({ organizationId: "club-1", memberId: "m1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  dependencies.getCurrentAttendee.mockResolvedValue({ account: { id: "a1" }, via: "attendee" });
  dependencies.attendeeSignInStepPending.mockResolvedValue(false);
  dependencies.getCurrentSession.mockResolvedValue({ user: null });
  dependencies.requireRosterAccess.mockResolvedValue({ actor: { kind: "ATTENDEE", accountId: "a1", sessionId: "s1" } });
  dependencies.saveOwnAccountPhoto.mockResolvedValue({ version: 5 });
  dependencies.saveRosterMemberPhoto.mockResolvedValue({ version: 6 });
  dependencies.eventAssetResponse.mockImplementation(async () => new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/webp" } }));
});

describe("attendee own photo route (#1640)", () => {
  it("returns 401 when signed out and does not save", async () => {
    dependencies.getCurrentAttendee.mockResolvedValue({ account: null, via: null });
    expect((await uploadOwn(upload("/api/attendee/profile/photo"))).status).toBe(401);
    expect(dependencies.saveOwnAccountPhoto).not.toHaveBeenCalled();
  });

  it("refuses a staff session that merely matches an attendee account", async () => {
    dependencies.getCurrentAttendee.mockResolvedValue({ account: { id: "a1" }, via: "staff" });
    expect((await uploadOwn(upload("/api/attendee/profile/photo"))).status).toBe(401);
  });

  it("saves the signed-in account's own photo only", async () => {
    const response = await uploadOwn(upload("/api/attendee/profile/photo"));
    expect(response.status).toBe(201);
    expect(dependencies.saveOwnAccountPhoto).toHaveBeenCalledWith("a1", expect.any(Uint8Array));
  });

  it("removes the signed-in account's own photo", async () => {
    const response = await deleteOwn(new Request(`${origin}/api/attendee/profile/photo`, { method: "DELETE", headers: { origin } }));
    expect(response.status).toBe(200);
    expect(dependencies.removeOwnAccountPhoto).toHaveBeenCalledWith("a1");
  });
});

describe("photo read route (#1640)", () => {
  it("needs a sign-in", async () => {
    dependencies.getCurrentAttendee.mockResolvedValue({ account: null, via: null });
    expect((await getPhoto(new Request(`${origin}/api/member-photos/account/a1`), photoParams("account", "a1"))).status).toBe(401);
  });

  it("answers not found when the viewer may not see the person, or the kind is unknown", async () => {
    dependencies.canViewMemberPhoto.mockResolvedValue(false);
    expect((await getPhoto(new Request(`${origin}/api/member-photos/account/a2`), photoParams("account", "a2"))).status).toBe(404);
    expect((await getPhoto(new Request(`${origin}/api/member-photos/other/a2`), photoParams("other", "a2"))).status).toBe(404);
    expect(dependencies.findMemberPhotoFile).not.toHaveBeenCalled();
  });

  it("serves the file to an allowed viewer", async () => {
    dependencies.canViewMemberPhoto.mockResolvedValue(true);
    dependencies.findMemberPhotoFile.mockResolvedValue("profile-photos/x.webp");
    const response = await getPhoto(new Request(`${origin}/api/member-photos/roster/m1?size=thumb`), photoParams("roster", "m1"));
    expect(response.status).toBe(200);
    expect(dependencies.findMemberPhotoFile).toHaveBeenCalledWith({ kind: "roster", id: "m1" }, "thumb");
  });

  it("lets only a system administrator remove someone else's photo", async () => {
    dependencies.getCurrentSession.mockResolvedValue({ user: { id: "s1", globalRole: null } });
    const request = () => new Request(`${origin}/api/member-photos/account/a1`, { method: "DELETE", headers: { origin } });
    expect((await deleteByStaff(request(), photoParams("account", "a1"))).status).toBe(403);
    dependencies.getCurrentSession.mockResolvedValue({ user: { id: "s1", globalRole: "SYSTEM_ADMIN" } });
    dependencies.removeMemberPhotoByStaff.mockResolvedValue(true);
    expect((await deleteByStaff(request(), photoParams("account", "a1"))).status).toBe(200);
    expect(dependencies.removeMemberPhotoByStaff).toHaveBeenCalledWith({ kind: "account", id: "a1" }, "s1");
  });
});

describe("director route (#1640)", () => {
  const url = "/api/attendee/clubs/club-1/roster/m1/photo";

  it("requires the club's manageTeam capability", async () => {
    await directorUpload(upload(url, { consent: CLUB_MEMBER_PHOTO_CONSENT_VERSION }), clubParams);
    expect(dependencies.requireRosterAccess).toHaveBeenCalledWith("club-1", expect.any(Date), "manageTeam");
  });

  it("refuses an upload without the consent version", async () => {
    expect((await directorUpload(upload(url), clubParams)).status).toBe(400);
    expect((await directorUpload(upload(url, { consent: "wrong" }), clubParams)).status).toBe(400);
    expect(dependencies.saveRosterMemberPhoto).not.toHaveBeenCalled();
  });

  it("saves with the director's name when consent is given", async () => {
    const response = await directorUpload(upload(url, { consent: CLUB_MEMBER_PHOTO_CONSENT_VERSION }), clubParams);
    expect(response.status).toBe(201);
    expect(dependencies.saveRosterMemberPhoto).toHaveBeenCalledWith("club-1", "m1", expect.any(Uint8Array), { kind: "account", accountId: "a1" }, "Dana Director");
  });

  it("answers 403 when the member is a minor or the switch is off", async () => {
    dependencies.saveRosterMemberPhoto.mockRejectedValue(new MemberPhotoError("NOT_ADULT", "Photos can only be added for adults."));
    const response = await directorUpload(upload(url, { consent: CLUB_MEMBER_PHOTO_CONSENT_VERSION }), clubParams);
    expect(response.status).toBe(403);
    expect((await response.json()).message).toBe("Photos can only be added for adults.");
  });
});

describe("removing a director-added photo from the profile (#1640)", () => {
  const request = () => new Request(`${origin}/api/attendee/profile/member-photos/m1`, { method: "DELETE", headers: { origin } });
  const context = { params: Promise.resolve({ memberId: "m1" }) };

  it("needs the account's own sign-in", async () => {
    dependencies.getCurrentAttendee.mockResolvedValue({ account: null, via: null });
    expect((await deleteLinked(request(), context)).status).toBe(401);
    expect(dependencies.removeLinkedRosterPhotoByAccount).not.toHaveBeenCalled();
  });

  it("removes for the signed-in account, and answers not found for a row that is not theirs", async () => {
    dependencies.removeLinkedRosterPhotoByAccount.mockResolvedValue(true);
    expect((await deleteLinked(request(), context)).status).toBe(200);
    expect(dependencies.removeLinkedRosterPhotoByAccount).toHaveBeenCalledWith("a1", "m1");
    dependencies.removeLinkedRosterPhotoByAccount.mockRejectedValue(new MemberPhotoError("NOT_FOUND", "That photo could not be found."));
    expect((await deleteLinked(request(), context)).status).toBe(404);
  });
});
