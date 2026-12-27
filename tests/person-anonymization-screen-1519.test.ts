import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPrisma: vi.fn(),
  writeAuditLog: vi.fn(),
  getCurrentSession: vi.fn(),
  removeProfilePhotosForPerson: vi.fn(),
  countFormUploadsForPerson: vi.fn(),
  removeFormUploadsForPerson: vi.fn(),
  countFormUploadsOnRegistrationsOf: vi.fn(),
  listMergedRecordIds: vi.fn(),
}));
// Attendee group override reasons (#89) are proven by `npm run test:attendee-groups`.
vi.mock("@/modules/attendee-groups/person-records", () => ({ clearOverrideReasonsForPerson: vi.fn() }));
vi.mock("@/modules/people/person-merge-repository", () => ({ listMergedRecordIds: mocks.listMergedRecordIds }));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/community/erasure", () => ({ removeCommunityVotesAndMentionsForPerson: vi.fn() }));
vi.mock("@/modules/event-photos/erasure", () => ({ markEventPhotosForRemoval: vi.fn(), removeMarkedEventPhotos: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/form-uploads/repository", () => ({
  countFormUploadsForPerson: mocks.countFormUploadsForPerson,
  removeFormUploadsForPerson: mocks.removeFormUploadsForPerson,
  countFormUploadsOnRegistrationsOf: mocks.countFormUploadsOnRegistrationsOf,
}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/profile-photos/repository", () => ({ removeProfilePhotosForPerson: mocks.removeProfilePhotosForPerson }));

import { POST as anonymizeRoute } from "@/app/api/people/[personId]/anonymize/route";
import { GET as searchRoute } from "@/app/api/people/anonymization-search/route";
import { PERSON_ANONYMIZED_REPLACEMENTS } from "@/modules/people/anonymization";
import {
  ANONYMIZATION_CONFIRMATION_WORD,
  openPersonForAnonymization,
  searchPeopleForAnonymization,
} from "@/modules/people/anonymization-staff";
import { ANONYMIZATION_CONFIRMATION_WORD as FORM_WORD, ANONYMIZATION_REASON_MIN, formFileResultText } from "@/components/person-anonymization-form";
import { mergedRecordsText } from "@/components/person-anonymization-text";

const person = { findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() };
const user = { findUnique: vi.fn() };
const personMatchCandidate = { updateMany: vi.fn() };
const exhibitorLead = { updateMany: vi.fn() };
const exhibitorContact = { deleteMany: vi.fn() };
const personAnonymization = { create: vi.fn() };
const attendeeAccount = { findMany: vi.fn(async () => []) };
const personMerge = { findMany: vi.fn(async () => []) };
const networkingProfile = { findMany: vi.fn(async () => []), deleteMany: vi.fn() };
const networkingMeeting = { updateMany: vi.fn() };
const networkingReport = { updateMany: vi.fn() };
// No youth account in these fixtures.
const youthAccount = { updateMany: async () => ({ count: 0 }) };
const clubQuizShare = { deleteMany: vi.fn(async () => ({ count: 0 })) };
const trainingCourseLink = { deleteMany: vi.fn(async () => ({ count: 0 })) };
const trainingCourseCompletion = { deleteMany: vi.fn(async () => ({ count: 0 })) };
const clubChatPushSubscription = { deleteMany: vi.fn() };
// No club records in these fixtures.
const clubRosterMember = { findMany: vi.fn(async () => []) };
const healthSnapshotHold = { findMany: vi.fn(async () => []) };
const clubParentSubmission = { findMany: vi.fn(async () => []) };
const tx = { youthAccount, clubQuizShare, trainingCourseLink, trainingCourseCompletion, $executeRaw: vi.fn(), person, user, personMatchCandidate, personAnonymization, exhibitorContact, exhibitorLead, attendeeAccount, networkingProfile, networkingMeeting, networkingReport, personMerge, clubChatPushSubscription, clubRosterMember, healthSnapshotHold, clubParentSubmission };

const none = { parentSignups: 0, parentInvitations: 0, contacts: 0, healthRecords: 0 };
const post = (body: unknown, personId = "person-1") =>
  (anonymizeRoute as unknown as (request: Request, context: unknown) => Promise<Response>)(
    new Request(`https://events.imsda.test/api/people/${personId}/anonymize`, { method: "POST", body: JSON.stringify(body) }),
    { params: Promise.resolve({ personId }) },
  );
const search = (query: string) =>
  (searchRoute as unknown as (request: Request) => Promise<Response>)(new Request(`https://events.imsda.test/api/people/anonymization-search?q=${encodeURIComponent(query)}`));
const session = (globalRole: string | null) => mocks.getCurrentSession.mockResolvedValue({
  user: { id: "usr-admin", email: "admin@example.test", displayName: "Admin Person", globalRole },
});
const valid = { reason: "Request 2026-14", confirmation: "ANONYMIZE" };

beforeEach(() => {
  vi.clearAllMocks();
  person.findMany.mockResolvedValue([]);
  mocks.getPrisma.mockReturnValue({ person, clubRosterMember, healthSnapshotHold, clubParentSubmission, $transaction: (callback: (client: typeof tx) => unknown) => callback(tx) });
  mocks.writeAuditLog.mockResolvedValue(undefined);
  mocks.removeProfilePhotosForPerson.mockResolvedValue(undefined);
  mocks.countFormUploadsForPerson.mockResolvedValue({ toDelete: 2, keptOnHold: 1, onSharedRegistrations: 4, registrationsToCheck: [] });
  mocks.removeFormUploadsForPerson.mockResolvedValue({ deleted: 2, keptOnHold: 1, failed: 0, onSharedRegistrations: 4 });
  mocks.countFormUploadsOnRegistrationsOf.mockResolvedValue(0);
  mocks.listMergedRecordIds.mockResolvedValue(["person-1"]);
  user.findUnique.mockResolvedValue({ globalRole: "SYSTEM_ADMIN" });
  person.findUnique.mockResolvedValue({ id: "person-1", anonymizedAt: null });
  person.updateMany.mockResolvedValue({ count: 1 });
  person.findMany.mockResolvedValue([]);
  session("SYSTEM_ADMIN");
});

describe("POST anonymize a person (#1519)", () => {
  it("is 401 without a session and 403 for everyone who is not a system administrator, changing and auditing nothing", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    expect((await post(valid)).status).toBe(401);
    for (const role of [null, "CLUBS_ADMIN", "EVENTS_ADMIN"]) {
      session(role);
      expect((await post(valid)).status).toBe(403);
    }
    expect(mocks.getPrisma).not.toHaveBeenCalled();
    expect(person.updateMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("answers malformed or missing JSON with 400 INVALID_REQUEST, not 500", async () => {
    for (const body of ["{not json", ""]) {
      const response = await (anonymizeRoute as unknown as (request: Request, context: unknown) => Promise<Response>)(
        new Request("https://events.imsda.test/api/people/person-1/anonymize", { method: "POST", body }),
        { params: Promise.resolve({ personId: "person-1" }) },
      );
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("INVALID_REQUEST");
    }
    expect(person.updateMany).not.toHaveBeenCalled();
  });

  it("requires a reason of at least five characters and the exact typed word, changing nothing otherwise", async () => {
    for (const body of [
      { reason: "", confirmation: "ANONYMIZE" },
      { reason: "abcd", confirmation: "ANONYMIZE" },
      { reason: "   abc  ", confirmation: "ANONYMIZE" },
      { reason: "Request 2026-14", confirmation: "" },
      { reason: "Request 2026-14", confirmation: "anonymize" },
      { reason: "Request 2026-14", confirmation: "yes" },
    ]) {
      expect((await post(body)).status).toBe(400);
    }
    expect((await post({ reason: "Request 2026-14" })).status).toBe(400);
    expect(person.updateMany).not.toHaveBeenCalled();
    expect(personAnonymization.create).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("anonymizes with one audit entry and a record that keeps the reason, without the reason or any personal value in the audit log", async () => {
    const response = await post({ reason: "  Request 2026-14  ", confirmation: "ANONYMIZE" });
    expect(response.status).toBe(200);
    // Their quiz links and results go too (#1702).
    expect(clubQuizShare.deleteMany).toHaveBeenCalledWith({ where: { rosterMember: { personId: "person-1" } } });
    // And their training course links and completions (#493).
    expect(trainingCourseLink.deleteMany).toHaveBeenCalledWith({ where: { rosterMember: { personId: "person-1" } } });
    expect(trainingCourseCompletion.deleteMany).toHaveBeenCalledWith({ where: { personId: "person-1" } });
    expect(clubChatPushSubscription.deleteMany).toHaveBeenCalledTimes(1);
    expect(await response.json()).toEqual({
      personId: "person-1", alreadyAnonymized: false, formFiles: { deleted: 2, keptOnHold: 1, failed: 0, onSharedRegistrations: 4 },
      mergedRecords: { count: 0, formFiles: 0 },
      records: { removed: none, kept: none, healthLinks: 0 },
    });
    expect(mocks.removeFormUploadsForPerson).toHaveBeenCalledWith("person-1", "usr-admin");

    expect(person.updateMany).toHaveBeenCalledWith({
      where: { id: "person-1", anonymizedAt: null },
      data: expect.objectContaining(PERSON_ANONYMIZED_REPLACEMENTS),
    });
    // Only the Person row and the youth account are written: nothing about registrations, payments, consent or audit rows is touched.
    expect(Object.keys(tx).filter((key) => key !== "$executeRaw")).toEqual(["youthAccount", "clubQuizShare", "trainingCourseLink", "trainingCourseCompletion", "person", "user", "personMatchCandidate", "personAnonymization", "exhibitorContact", "exhibitorLead", "attendeeAccount", "networkingProfile", "networkingMeeting", "networkingReport", "personMerge", "clubChatPushSubscription", "clubRosterMember", "healthSnapshotHold", "clubParentSubmission"]);
    expect(personAnonymization.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ personId: "person-1", approvedByUserId: "usr-admin", approvalReference: "Request 2026-14" }),
    });
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);
    const entry = mocks.writeAuditLog.mock.calls[0][0];
    expect(entry).toMatchObject({ actorUserId: "usr-admin", action: "PERSON_ANONYMIZED", entityType: "Person", entityId: "person-1" });
    expect(JSON.stringify(entry)).not.toContain("Request 2026-14");
    expect(mocks.writeAuditLog.mock.calls[0][1]).toBe(tx);
  });

  it("is a no-op for a person who is already anonymized", async () => {
    person.findUnique.mockResolvedValue({ id: "person-1", anonymizedAt: new Date("2026-12-01T00:00:00Z") });
    const response = await post(valid);
    expect(response.status).toBe(200);
    expect((await response.json()).alreadyAnonymized).toBe(true);
    expect(person.updateMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("is 404 for a person who does not exist", async () => {
    person.findUnique.mockResolvedValue(null);
    expect((await post(valid, "missing")).status).toBe(404);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("keeps the service's own administrator check when the account behind the session is not one", async () => {
    user.findUnique.mockResolvedValue({ globalRole: "EVENTS_ADMIN" });
    expect((await post(valid)).status).toBe(403);
    expect(person.updateMany).not.toHaveBeenCalled();
  });
});

describe("finding and opening a person (#1519)", () => {
  it("lists the first people for an empty search and audits it with a query length of zero", async () => {
    person.findMany.mockResolvedValue([]);
    const { results } = await searchPeopleForAnonymization("usr-admin", "   ");
    expect(results).toEqual([]);
    expect(person.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { AND: [] }, take: 20 }));
    expect(mocks.writeAuditLog.mock.calls[0][0].metadata).toMatchObject({ surface: "ANONYMIZATION_PERSON_SEARCH", queryLength: 0 });
  });

  it("matches a full name by requiring every word in the first name, last name or email", async () => {
    person.findMany.mockResolvedValue([]);
    await searchPeopleForAnonymization("usr-admin", "  Avery   Sample ");
    const word = (text: string) => {
      const contains = { contains: text, mode: "insensitive" };
      return { OR: [{ firstName: contains }, { lastName: contains }, { normalizedEmail: contains }] };
    };
    expect(person.findMany.mock.calls[0][0].where).toEqual({ AND: [word("Avery"), word("Sample")] });
    expect(mocks.writeAuditLog.mock.calls[0][0].metadata).toMatchObject({ queryLength: 12 });
  });

  it("audits a search by ids and query length only, never the query", async () => {
    person.findMany.mockResolvedValue([{ id: "person-1", firstName: "Avery", lastName: "Sample", normalizedEmail: "avery@example.test", anonymizedAt: null }]);
    const { results } = await searchPeopleForAnonymization("usr-admin", "avery");
    expect(results).toEqual([{ personId: "person-1", name: "Avery Sample", email: "avery@example.test", anonymized: false }]);
    const entry = mocks.writeAuditLog.mock.calls[0][0];
    expect(entry.metadata).toMatchObject({ surface: "ANONYMIZATION_PERSON_SEARCH", resultIds: ["person-1"], queryLength: 5 });
    expect(JSON.stringify(entry)).not.toContain("avery");
  });

  it("audits opening a person before returning what will change and what stays", async () => {
    person.findUnique.mockResolvedValue({
      id: "person-1", firstName: "Avery", lastName: "Sample", normalizedEmail: "avery@example.test", phone: "(515) 555-0100",
      anonymizedAt: null, _count: { heldRegistrations: 3 },
    });
    const preview = await openPersonForAnonymization("usr-admin", "person-1");
    expect(preview).toEqual({
      personId: "person-1", anonymized: false, registrationCount: 3, formFiles: { toDelete: 2, keptOnHold: 1, onSharedRegistrations: 4, registrationsToCheck: [] },
      mergedRecords: { count: 0, formFiles: 0 },
      records: { removed: none, kept: none, healthLinks: 0 },
      current: { name: "Avery Sample", email: "avery@example.test", phone: "(515) 555-0100" },
    });
    expect(mocks.writeAuditLog.mock.calls[0][0].metadata).toMatchObject({ surface: "ANONYMIZATION_PERSON_OPENED", resultIds: ["person-1"] });
    expect(JSON.stringify(mocks.writeAuditLog.mock.calls[0][0])).not.toContain("555-0100");
  });
});

describe("merged records (#1519)", () => {
  it("warns about the records merged with this person that are not anonymized, with their file count", async () => {
    mocks.listMergedRecordIds.mockResolvedValue(["person-0", "person-1", "person-2"]);
    person.findMany.mockResolvedValue([{ id: "person-0" }]);
    mocks.countFormUploadsOnRegistrationsOf.mockResolvedValue(3);
    person.findUnique.mockResolvedValue({
      id: "person-1", firstName: "Avery", lastName: "Sample", normalizedEmail: null, phone: null, anonymizedAt: null, _count: { heldRegistrations: 0 },
    });
    const preview = await openPersonForAnonymization("usr-admin", "person-1");
    expect(preview.mergedRecords).toEqual({ count: 1, formFiles: 3 });
    expect(person.findMany).toHaveBeenCalledWith({ where: { id: { in: ["person-0", "person-2"] }, anonymizedAt: null }, select: { id: true } });
    expect(mocks.countFormUploadsOnRegistrationsOf).toHaveBeenCalledWith(["person-0"]);
    expect(mergedRecordsText(preview.mergedRecords)).toBe("1 other record is merged with this person and is not anonymized. Anonymize each one too. Uploaded form files on their registrations: 3.");
  });

  it("still reports the anonymization when merged records cannot be checked", async () => {
    mocks.listMergedRecordIds.mockRejectedValue(new Error("synthetic lookup failure"));
    const response = await post(valid);
    expect(response.status).toBe(200);
    expect((await response.json()).mergedRecords).toBeNull();
  });
});

describe("GET the people search route (#1519)", () => {
  it("is 401 without a session and 403 for everyone who is not a system administrator, reading nothing", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    expect((await search("avery")).status).toBe(401);
    for (const role of [null, "CLUBS_ADMIN", "EVENTS_ADMIN"]) {
      session(role);
      expect((await search("avery")).status).toBe(403);
    }
    expect(person.findMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("returns the matches, never cached, for a system administrator", async () => {
    person.findMany.mockResolvedValue([{ id: "person-1", firstName: "Avery", lastName: "Sample", normalizedEmail: "avery@example.test", anonymizedAt: null }]);
    const response = await search("avery");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ results: [{ personId: "person-1", name: "Avery Sample", email: "avery@example.test", anonymized: false }], limit: 20 });
  });
});

describe("the screen (#1519)", () => {
  it("says which files were not deleted", () => {
    expect(formFileResultText({ deleted: 1, keptOnHold: 0, failed: 0, onSharedRegistrations: 2 }))
      .toBe("Deleted 1 uploaded form file. Not deleted: 2 uploaded form files on shared registrations, check by hand.");
  });

  const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");

  it("keeps the form's confirmation word and reason length in step with the server", () => {
    expect(FORM_WORD).toBe(ANONYMIZATION_CONFIRMATION_WORD);
    expect(ANONYMIZATION_REASON_MIN).toBe(5);
  });

  it("checks the system administrator gate on the page and the route, and offers the page only to them", () => {
    expect(read("app/(workspace)/people/anonymize/page.tsx")).toMatch(/isDisclosureAllowed\("ANONYMIZATION_RECORD", staffIdentityAudience\(user\), "EDIT"\)\) redirect\("\/no-access"\)/);
    expect(read("app/api/people/[personId]/anonymize/route.ts")).toContain("requirePersonAnonymizationPermission()");
    expect(read("app/(workspace)/people/page.tsx")).toMatch(/canReviewPeopleMatches && <li><a href="\/people\/anonymize"/);
  });

  it("lists the registrations to check by hand, linked, also for an anonymized person", () => {
    const page = read("app/(workspace)/people/anonymize/page.tsx");
    expect(page).toContain("Registrations to check by hand");
    expect(page).toContain("/people?event=${encodeURIComponent(item.eventId)}&registration=${encodeURIComponent(item.registrationId)}");
    // Outside the panels that are hidden once the person is anonymized.
    expect(page).toMatch(/\) : null\}\s*<PersonAnonymizationForm/);
    expect(page.indexOf("Registrations to check by hand")).toBeGreaterThan(page.indexOf("Uploaded form files"));
    expect(page).toMatch(/\)\}\s*\{preview\.formFiles\.registrationsToCheck\.length > 0/);
  });

  it("says what is replaced, what stays and that it cannot be undone", () => {
    const page = read("app/(workspace)/people/anonymize/page.tsx");
    for (const text of ["Will be replaced", "Stays as it is", "Registrations", "Payments", "Consent and acknowledgment evidence", "The audit history", "cannot be undone"]) {
      expect(page).toContain(text);
    }
  });
});

describe("the screen's search and result message (#1519)", () => {
  const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");

  it("searches by fetch as you type and never puts the words in the page address", () => {
    const page = read("app/(workspace)/people/anonymize/page.tsx");
    expect(page).not.toMatch(/<form|method="get"|params\.q|searchPeopleForAnonymization/);
    const box = read("components/person-anonymization-search.tsx");
    expect(box).toContain("useClientSearch");
    expect(box).toContain("/api/people/anonymization-search?q=");
    expect(box).not.toMatch(/addressParam|writeAddressParams|router\.|history\./);
    expect(box).not.toMatch(/<label[^>]*>[^]*<button[^]*<\/label>/);
  });

  it("hides the replaced and stays panels once anonymized, and says copied registration details are untouched", () => {
    const page = read("app/(workspace)/people/anonymize/page.tsx");
    expect(page).toMatch(/preview\.anonymized \? null : \(\s*<div className=\{styles\.panels\}>/);
    expect(page).toContain("Names and contact details already copied into a registration are not changed by this.");
  });

  it("announces Anonymized. in a live region that is mounted first and takes focus", () => {
    const form = read("components/person-anonymization-form.tsx");
    expect(form).toContain('text: "Anonymized."');
    expect(form).toMatch(/role="status" aria-live="polite"/);
    expect(form).toContain("messageRef.current?.focus()");
    expect(form).toContain("Done. The name, email and phone were replaced.");
  });
});
