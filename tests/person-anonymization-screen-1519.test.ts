import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPrisma: vi.fn(),
  writeAuditLog: vi.fn(),
  getCurrentSession: vi.fn(),
  removeProfilePhotosForPerson: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/profile-photos/repository", () => ({ removeProfilePhotosForPerson: mocks.removeProfilePhotosForPerson }));

import { POST as anonymizeRoute } from "@/app/api/people/[personId]/anonymize/route";
import { PERSON_ANONYMIZED_REPLACEMENTS } from "@/modules/people/anonymization";
import {
  ANONYMIZATION_CONFIRMATION_WORD,
  openPersonForAnonymization,
  searchPeopleForAnonymization,
} from "@/modules/people/anonymization-staff";
import { ANONYMIZATION_CONFIRMATION_WORD as FORM_WORD, ANONYMIZATION_REASON_MIN } from "@/components/person-anonymization-form";

const person = { findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() };
const user = { findUnique: vi.fn() };
const personMatchCandidate = { updateMany: vi.fn() };
const personAnonymization = { create: vi.fn() };
const tx = { $executeRaw: vi.fn(), person, user, personMatchCandidate, personAnonymization };

const post = (body: unknown, personId = "person-1") =>
  (anonymizeRoute as unknown as (request: Request, context: unknown) => Promise<Response>)(
    new Request(`https://events.imsda.test/api/people/${personId}/anonymize`, { method: "POST", body: JSON.stringify(body) }),
    { params: Promise.resolve({ personId }) },
  );
const session = (globalRole: string | null) => mocks.getCurrentSession.mockResolvedValue({
  user: { id: "usr-admin", email: "admin@example.test", displayName: "Admin Person", globalRole },
});
const valid = { reason: "Request 2026-14", confirmation: "ANONYMIZE" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getPrisma.mockReturnValue({ person, $transaction: (callback: (client: typeof tx) => unknown) => callback(tx) });
  mocks.writeAuditLog.mockResolvedValue(undefined);
  mocks.removeProfilePhotosForPerson.mockResolvedValue(undefined);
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
    expect(await response.json()).toEqual({ personId: "person-1", alreadyAnonymized: false });

    expect(person.updateMany).toHaveBeenCalledWith({
      where: { id: "person-1", anonymizedAt: null },
      data: expect.objectContaining(PERSON_ANONYMIZED_REPLACEMENTS),
    });
    // Only the Person row is written: nothing about registrations, payments, consent or audit rows is touched.
    expect(Object.keys(tx).filter((key) => key !== "$executeRaw")).toEqual(["person", "user", "personMatchCandidate", "personAnonymization"]);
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
  it("refuses a short query without reading or auditing", async () => {
    await expect(searchPeopleForAnonymization("usr-admin", " ab ")).rejects.toMatchObject({ code: "QUERY_TOO_SHORT" });
    expect(person.findMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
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
      personId: "person-1", anonymized: false, registrationCount: 3,
      current: { name: "Avery Sample", email: "avery@example.test", phone: "(515) 555-0100" },
    });
    expect(mocks.writeAuditLog.mock.calls[0][0].metadata).toMatchObject({ surface: "ANONYMIZATION_PERSON_OPENED", resultIds: ["person-1"] });
    expect(JSON.stringify(mocks.writeAuditLog.mock.calls[0][0])).not.toContain("555-0100");
  });
});

describe("the screen (#1519)", () => {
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

  it("says what is replaced, what stays and that it cannot be undone", () => {
    const page = read("app/(workspace)/people/anonymize/page.tsx");
    for (const text of ["Will be replaced", "Stays as it is", "Registrations", "Payments", "Consent and acknowledgment evidence", "The audit history", "cannot be undone"]) {
      expect(page).toContain(text);
    }
  });
});
