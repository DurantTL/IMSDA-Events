/* eslint-disable @typescript-eslint/no-explicit-any -- a loose in-memory stand-in for the Prisma client */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDataKeyringForTests, setDataKeyStateForTests } from "@/lib/data-key/keyring";
import { DataKeyUnavailableError } from "@/lib/secret-box";
import { HealthRecordLockedError } from "@/modules/health-records/locked-error";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { healthMarkers, syntheticRecord } from "./health-records-fixtures";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  env: { HEALTH_RECORDS_ENABLED: true, SECRET_ENCRYPTION_KEY: "a-synthetic-encryption-key-for-health-record-tests", APP_BASE_URL: "https://events.imsda.test" } as Record<string, unknown>,
  audit: [] as Array<Record<string, unknown>>,
  records: [] as Array<Record<string, any>>,
  fields: [] as Array<Record<string, any>>,
  links: [] as Array<Record<string, any>>,
  outbox: [] as Array<Record<string, any>>,
  prismaTouched: vi.fn(),
  emailConfigured: true,
  members: [] as Array<Record<string, any>>,
  eventRegistrations: [] as Array<Record<string, any>>,
  /** Stored privacy acknowledgments (#923); `ackAll` acknowledges everyone, for the tests that are not about it. */
  acks: [] as Array<Record<string, any>>,
  ackAll: true,
  /** Break-glass grants and the uses recorded against them (#929). */
  grants: [] as Array<{ id: string; userId: string; personId: string; expiresAt: Date }>,
  uses: [] as Array<Record<string, any>>,
}));

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (expected && typeof expected === "object" && !(expected instanceof Date)) {
      const condition = expected as Record<string, unknown>;
      if ("gt" in condition) return (row[key] as Date) > (condition.gt as Date);
      if ("in" in condition) return (condition.in as unknown[]).includes(row[key]);
      return true;
    }
    return row[key] === expected;
  });
}

const client: any = {
  clubRosterMember: {
    findMany: async ({ where }: { where: { id: { in: string[] }; organizationId: string } }) =>
      state.members.filter((member) => where.id.in.includes(member.id) && member.organizationId === where.organizationId),
    findFirst: async ({ where }: { where: Row }) => {
      if (where.personId) {
        return state.members.find((member) => member.organizationId === where.organizationId && member.personId === where.personId && member.clubYear === where.clubYear && member.status === where.status) ?? null;
      }
      state.prismaTouched("clubRosterMember.findFirst");
      return state.members.find((member) => member.id === where.id && member.organizationId === where.organizationId && member.status === "ACTIVE" && (where.clubYear === undefined || member.clubYear === where.clubYear)) ?? null;
    },
  },
  clubEventRegistration: {
    findFirst: async ({ where }: { where: Row }) => {
      state.prismaTouched("clubEventRegistration.findFirst");
      const registration = where.registration as { status: { in: string[] }; attendees: { some: { personId: string } } };
      return state.eventRegistrations.find((row) => row.eventId === where.eventId
        && row.organizationId === where.organizationId
        && registration.status.in.includes(row.status)
        && row.attendeePersonIds.includes(registration.attendees.some.personId)) ?? null;
    },
  },
  healthRecord: {
    findUnique: async ({ where }: { where: Row }) => {
      state.prismaTouched("healthRecord.findUnique");
      const record = state.records.find((row) => row.rosterMemberId === where.rosterMemberId);
      return record ? { ...record, fields: state.fields.filter((field) => field.recordId === record.id) } : null;
    },
    findFirst: async ({ where }: { where: Row }) => {
      state.prismaTouched("healthRecord.findFirst");
      const personId = (where.rosterMember as { personId: string }).personId;
      const record = state.records.find((row) => row.organizationId === where.organizationId && state.members.find((m) => m.id === row.rosterMemberId)?.personId === personId);
      return record ? { ...record, fields: state.fields.filter((field) => field.recordId === record.id) } : null;
    },
    findMany: async ({ where }: { where: Row }) => {
      const withPerson = (row: Record<string, any>) => ({ ...row, rosterMember: { personId: state.members.find((member) => member.id === row.rosterMemberId)?.personId ?? null } });
      const { OR, ...rest } = where as { OR?: Array<Record<string, any>> } & Row;
      return state.records
        .filter((row) => matches(row, rest))
        .filter((row) => !OR || OR.some((clause) => (clause.rosterMemberId ? clause.rosterMemberId.in.includes(row.rosterMemberId) : clause.rosterMember.personId.in.includes(withPerson(row).rosterMember.personId))))
        .map(withPerson);
    },
    create: async ({ data }: { data: Row }) => {
      state.prismaTouched("healthRecord.create");
      const { fields, ...record } = data as { fields?: { create: Row[] } } & Row;
      state.records.push({ ...record });
      for (const field of fields?.create ?? []) state.fields.push({ recordId: record.id, ...field });
      return record;
    },
    update: async ({ where, data }: { where: Row; data: Row }) => {
      state.prismaTouched("healthRecord.update");
      Object.assign(state.records.find((row) => row.id === where.id)!, data);
    },
  },
  healthRecordField: {
    deleteMany: async ({ where }: { where: Row }) => {
      state.fields = state.fields.filter((field) => field.recordId !== where.recordId);
    },
    createMany: async ({ data }: { data: Row[] }) => {
      state.fields.push(...data);
    },
  },
  healthRecordLink: {
    create: async ({ data }: { data: Row }) => {
      const link = { id: `link-${state.links.length + 1}`, status: "OPEN", tokenHash: null, messageId: null, ...data };
      state.links.push(link);
      return link;
    },
    update: async ({ where, data }: { where: Row; data: Row }) => {
      Object.assign(state.links.find((row) => row.id === where.id)!, data);
    },
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const hits = state.links.filter((row) => matches(row, where));
      for (const hit of hits) Object.assign(hit, data);
      return { count: hits.length };
    },
    findUnique: async ({ where }: { where: Row }) => {
      if (where.messageId) return state.links.find((row) => row.messageId === where.messageId) ?? null;
      const link = state.links.find((row) => row.tokenHash && row.tokenHash === where.tokenHash);
      if (!link) return null;
      const member = state.members.find((row) => row.id === link.rosterMemberId)!;
      return { ...link, rosterMember: { id: member.id, personId: member.personId, status: member.status, clubYear: member.clubYear, person: member.person, organization: member.organization } };
    },
    findFirst: async ({ where }: { where: Row }) => state.links.find((row) => matches(row, where)) ?? null,
    findMany: async ({ where }: { where: Row }) => state.links.filter((row) => matches(row, where)),
  },
  healthPrivacyAcknowledgment: {
    findFirst: async ({ where }: { where: Row }) => {
      return state.acks.find((row) => matches(row, where)) ?? (state.ackAll ? { id: "ack-all" } : null);
    },
    create: async ({ data }: { data: Row }) => {
      state.acks.push({ id: `ack-${state.acks.length + 1}`, ...data });
    },
  },
  healthSnapshotBreakGlass: {
    findMany: async ({ where }: { where: { userId: string; personId: { in: string[] }; expiresAt: { gt: Date } } }) =>
      state.grants
        .filter((grant) => grant.userId === where.userId && where.personId.in.includes(grant.personId) && grant.expiresAt > where.expiresAt.gt)
        .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime()),
  },
  healthBreakGlassUse: {
    create: async ({ data }: { data: Record<string, any> }) => {
      state.uses.push({ id: `use-${state.uses.length + 1}`, ...data });
      return { id: `use-${state.uses.length}` };
    },
  },
  messageOutbox: {
    create: async ({ data }: { data: Row }) => {
      const message = { id: `message-${state.outbox.length + 1}`, ...data };
      state.outbox.push(message);
      return message;
    },
  },
  $queryRaw: async () => [],
  $transaction: async (work: (tx: unknown) => unknown) => work(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => state.env }));
vi.mock("@/modules/audit/audit-service", () => ({
  writeAuditLog: async (entry: Record<string, unknown>) => {
    state.audit.push(entry);
  },
}));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => state.emailConfigured,
  getAccountEmailSender: () => ({ name: "IMAdventist", address: "events@example.test", replyTo: null }),
}));

import { recordHealthPrivacyAcknowledgment } from "@/modules/health-records/acknowledgment";
import { HEALTH_PRIVACY_ACK_VERSION } from "@/modules/health-records/acknowledgment-domain";
import { openHealthField } from "@/modules/health-records/crypto";
import { HealthRecordError } from "@/modules/health-records/errors";
import { prepareHealthRecordLinkBodyForDelivery } from "@/modules/health-records/link-email";
import {
  confirmHealthRecord,
  createHealthRecordLink,
  healthEntryStatusesForMembers,
  healthRecordFlagsForRoster,
  healthSummariesForMembers,
  listHealthRecordLinks,
  resolveHealthLinkForFill,
  revokeHealthRecordLink,
  saveHealthRecord,
  submitHealthRecordViaLink,
  viewHealthEntryStatus,
  viewHealthRecord,
} from "@/modules/health-records/repository";
import type { HealthViewer } from "@/modules/health-records/domain";

const now = new Date("2026-10-05T15:00:00Z");
const leader: HealthViewer = { kind: "CLUB_LEADER", organizationId: "club-a", accountId: "acct-1" };
const otherLeader: HealthViewer = { kind: "CLUB_LEADER", organizationId: "club-b", accountId: "acct-9" };
const staff: HealthViewer = { kind: "HEALTH_ROLE", userId: "staff-1", eventIds: ["event-1"] };
const admin: HealthViewer = { kind: "SYSTEM_ADMIN", userId: "admin-1" };
const coordinator: HealthViewer = { kind: "AREA_COORDINATOR", accountId: "acct-coord", kinds: ["PATHFINDER"] };
const TOKEN = "T".repeat(43);

/** Each audit row as its action and, for a refusal, the reason. */
const refusals = () => state.audit.map((entry) => [entry.action, (entry.metadata as { reason?: string }).reason]);

/** An unexpired break-glass grant (default: 24 hours from `now`) for one administrator and person. */
function grantBreakGlass(userId: string, personId: string, expiresAt = new Date(now.getTime() + 24 * 3_600_000)) {
  const id = `grant-${state.grants.length + 1}`;
  state.grants.push({ id, userId, personId, expiresAt });
  return id;
}

function resetState() {
  state.env.HEALTH_RECORDS_ENABLED = true;
  state.audit = [];
  state.records = [];
  state.fields = [];
  state.links = [];
  state.outbox = [];
  state.acks = [];
  state.ackAll = true;
  state.grants = [];
  state.uses = [];
  state.eventRegistrations = [{
    eventId: "event-1",
    organizationId: "club-a",
    status: "CONFIRMED",
    attendeePersonIds: ["person-1"],
    event: { timezone: "America/Chicago", endsAt: new Date("2026-10-11T18:00:00Z"), isPublished: true },
  }];
  state.emailConfigured = true;
  state.prismaTouched.mockClear();
  state.members = [{
    id: "member-1",
    organizationId: "club-a",
    clubYear: "2026-27",
    status: "ACTIVE",
    personId: "person-1",
    person: { firstName: "Casey", lastName: "Sample" },
    organization: { name: "Synthetic Pathfinders", isActive: true, type: "CLUB", parentOrganization: { name: "Synthetic Church" } },
  }];
}

describe("with HEALTH_RECORDS_ENABLED off", () => {
  beforeEach(() => {
    resetState();
    state.env.HEALTH_RECORDS_ENABLED = false;
  });

  it("refuses every operation as not found, touches no table and stores nothing", async () => {
    const attempts = [
      () => viewHealthRecord(leader, "club-a", "member-1", now),
      () => saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now),
      () => confirmHealthRecord(leader, "club-a", "member-1", now),
      () => healthSummariesForMembers(leader, "club-a", ["member-1"], now),
      () => createHealthRecordLink(leader, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: "p@example.test" }, now),
      () => listHealthRecordLinks(leader, "club-a", "member-1", now),
      () => revokeHealthRecordLink(leader, "club-a", "link-1", now),
      () => resolveHealthLinkForFill(TOKEN, now),
      () => submitHealthRecordViaLink(TOKEN, syntheticRecord, now),
    ];
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toMatchObject({ name: "HealthRecordError", code: "NOT_FOUND" });
    }
    expect(state.prismaTouched).not.toHaveBeenCalled();
    expect(state.records).toHaveLength(0);
    expect(state.fields).toHaveLength(0);
    expect(state.links).toHaveLength(0);
    expect(state.outbox).toHaveLength(0);
    expect(state.audit).toHaveLength(0);
  });

  it("treats anything but the exact value true as off, and an unreadable environment as off", async () => {
    const { healthRecordsEnabled } = await import("@/modules/health-records/flag");
    for (const value of [undefined, false, "TRUE", "yes", 1]) {
      state.env.HEALTH_RECORDS_ENABLED = value;
      expect(healthRecordsEnabled()).toBe(false);
    }
    state.env.HEALTH_RECORDS_ENABLED = true;
    expect(healthRecordsEnabled()).toBe(true);
  });
});

describe("director entry and viewing", () => {
  beforeEach(resetState);

  it("seals every field separately and leaves no health text in the stored rows", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    expect(state.records).toHaveLength(1);
    const record = state.records[0]!;
    expect(record.hasHealthNote).toBe(true);
    expect(record.confirmedClubYear).toBe("2026-27");
    const stored = JSON.stringify([state.records, state.fields]);
    for (const marker of healthMarkers) expect(stored).not.toContain(marker);
    // One ciphertext per field, none shared, each in the sealed format.
    const sealed = state.fields.map((field) => field.sealedValue as string);
    expect(new Set(sealed).size).toBe(sealed.length);
    expect(sealed.every((value) => value.startsWith("v1."))).toBe(true);
    expect(state.fields.map((field) => field.fieldKey)).toContain("allergyDetails");
  });

  it("opens a field only under its own record and field", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    const recordId = state.records[0]!.id as string;
    const medications = state.fields.find((field) => field.fieldKey === "medications")!;
    expect(openHealthField(recordId, "medications", medications.sealedValue)).toBe("Synthetic medication note");
    expect(() => openHealthField(recordId, "allergyDetails", medications.sealedValue)).toThrow(HealthRecordError);
    expect(() => openHealthField("another-record", "medications", medications.sealedValue)).toThrow(HealthRecordError);
  });

  it("round-trips through the Health tab and audits the view without any health text", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.audit = [];
    const view = await viewHealthRecord(leader, "club-a", "member-1", now);
    expect(view.status).toBe("CURRENT");
    expect(view.canEdit).toBe(true);
    expect(view.values.medications).toBe("Synthetic medication note");
    expect(view.club).toEqual({ name: "Synthetic Pathfinders", sponsoringChurch: "Synthetic Church" });
    expect(state.audit).toHaveLength(1);
    expect(state.audit[0]).toMatchObject({ action: "HEALTH_RECORD_VIEWED", entityType: "HealthRecord" });
    for (const marker of healthMarkers) expect(JSON.stringify(state.audit)).not.toContain(marker);
  });

  it("shows the record as locked, with the member's name, and records no view, while the personal-data key is unavailable (#1652)", async () => {
    setDataKeyStateForTests({ kind: "ready", ring: { current: { version: 1, ikm: Buffer.alloc(32, 97) } } });
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    expect(state.fields[0]!.sealedValue.startsWith("d1.")).toBe(true);
    state.audit = [];
    setDataKeyStateForTests({ kind: "unavailable", reason: "access-denied" });
    try {
      const failure = await viewHealthRecord(leader, "club-a", "member-1", now).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(HealthRecordLockedError);
      expect(failure).toBeInstanceOf(DataKeyUnavailableError);
      expect((failure as HealthRecordLockedError).clubName).toBe("Synthetic Pathfinders");
      expect(state.audit).toEqual([]);
      for (const marker of healthMarkers) expect(JSON.stringify(failure)).not.toContain(marker);
    } finally {
      resetDataKeyringForTests();
    }
  });

  it("treats a record on a version not loaded as locked while the previous key failed to load: no audit (#1652)", async () => {
    setDataKeyStateForTests({ kind: "ready", ring: { current: { version: 1, ikm: Buffer.alloc(32, 97) } } });
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.audit = [];
    setDataKeyStateForTests({ kind: "ready", ring: { current: { version: 2, ikm: Buffer.alloc(32, 98) }, previousProblem: "access-denied" } });
    try {
      await expect(viewHealthRecord(leader, "club-a", "member-1", now)).rejects.toBeInstanceOf(HealthRecordLockedError);
      expect(state.audit).toEqual([]);
    } finally {
      resetDataKeyringForTests();
    }
  });

  it("audits the view before it opens anything, including a record that turns out to be unreadable but is not locked (ADR 0005)", async () => {
    setDataKeyStateForTests({ kind: "ready", ring: { current: { version: 1, ikm: Buffer.alloc(32, 97) } } });
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    try {
      // A normal view: audited, and the audit is written before the values are opened.
      state.audit = [];
      const view = await viewHealthRecord(leader, "club-a", "member-1", now);
      expect(view.values.medications).toBe("Synthetic medication note");
      expect(state.audit.map((entry) => entry.action)).toEqual(["HEALTH_RECORD_VIEWED"]);

      // A damaged value whose key is loaded is not "locked": the view is audited, then fails as unreadable.
      state.audit = [];
      const field = state.fields.find((candidate) => candidate.fieldKey === "medications")!;
      const parts = (field.sealedValue as string).split(".");
      parts[4] = "AAAA";
      field.sealedValue = parts.join(".");
      const failure = await viewHealthRecord(leader, "club-a", "member-1", now).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(HealthRecordError);
      expect(failure).not.toBeInstanceOf(HealthRecordLockedError);
      expect(state.audit.map((entry) => entry.action)).toEqual(["HEALTH_RECORD_VIEWED"]);
    } finally {
      resetDataKeyringForTests();
    }
  });

  it("uses no break-glass grant and writes no audit entry for a locked load by a system administrator (#1652)", async () => {
    setDataKeyStateForTests({ kind: "ready", ring: { current: { version: 1, ikm: Buffer.alloc(32, 97) } } });
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.audit = [];
    grantBreakGlass("admin-1", state.members.find((member) => member.id === "member-1")!.personId as string);
    setDataKeyStateForTests({ kind: "unavailable", reason: "vault-unreachable" });
    try {
      await expect(viewHealthRecord(admin, "club-a", "member-1", now)).rejects.toBeInstanceOf(DataKeyUnavailableError);
      expect(state.audit).toEqual([]);
      expect(state.uses).toEqual([]);
    } finally {
      resetDataKeyringForTests();
    }
  });

  it("audits every create and update with a field count and no health text", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    await saveHealthRecord(leader, "club-a", "member-1", { ...syntheticRecord, medications: "Synthetic second note" }, now);
    expect(state.audit.map((entry) => entry.action)).toEqual(["HEALTH_RECORD_CREATED", "HEALTH_RECORD_UPDATED"]);
    expect(state.records).toHaveLength(1);
    const text = JSON.stringify(state.audit);
    for (const marker of [...healthMarkers, "Synthetic second note"]) expect(text).not.toContain(marker);
    expect(state.audit[0]!.metadata).toMatchObject({ fieldCount: expect.any(Number), organizationId: "club-a", rosterMemberId: "member-1" });
  });

  it("shows Needs update for a record not confirmed this club year, and confirming clears it", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.records[0]!.confirmedClubYear = "2025-26";
    expect((await viewHealthRecord(leader, "club-a", "member-1", now)).status).toBe("NEEDS_UPDATE");
    expect((await healthSummariesForMembers(leader, "club-a", ["member-1"], now))["member-1"]).toEqual({ status: "NEEDS_UPDATE", hasHealthNote: true });
    await confirmHealthRecord(leader, "club-a", "member-1", now);
    expect(state.records[0]!.confirmedClubYear).toBe("2026-27");
    expect((await viewHealthRecord(leader, "club-a", "member-1", now)).status).toBe("CURRENT");
    expect(state.audit.map((entry) => entry.action)).toContain("HEALTH_RECORD_CONFIRMED");
  });

  it("carries a previous year's record to the person's new roster row as Needs update", async () => {
    state.members[0]!.clubYear = "2025-26";
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, new Date("2025-10-05T15:00:00Z"));
    state.members.push({ ...state.members[0]!, id: "member-2", clubYear: "2026-27" });
    // The Health tab's summaries follow the person the same way.
    expect((await healthSummariesForMembers(leader, "club-a", ["member-2"], now))["member-2"]).toEqual({ status: "NEEDS_UPDATE", hasHealthNote: true });
    const view = await viewHealthRecord(leader, "club-a", "member-2", now);
    expect(view.status).toBe("NEEDS_UPDATE");
    expect(view.values.medications).toBe("Synthetic medication note");
    await confirmHealthRecord(leader, "club-a", "member-2", now);
    expect(state.records[0]!.rosterMemberId).toBe("member-2");
  });

  it("denies another club's director as not found, before any record is read or written", async () => {
    await expect(viewHealthRecord(otherLeader, "club-a", "member-1", now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    await expect(saveHealthRecord(otherLeader, "club-a", "member-1", syntheticRecord, now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect(refusals()).toEqual([["HEALTH_RECORD_ACCESS_REFUSED", "OTHER_CLUB"], ["HEALTH_RECORD_SAVE_REFUSED", "OTHER_CLUB"]]);
    expect(state.prismaTouched).not.toHaveBeenCalled();
    expect(state.records).toHaveLength(0);
  });

  it("lets a system administrator with break-glass view any club but never edit, confirm or send links", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.audit = [];
    grantBreakGlass("admin-1", "person-1");
    const view = await viewHealthRecord(admin, "club-a", "member-1", now);
    expect(view.canEdit).toBe(false);
    expect(state.audit[0]).toMatchObject({ action: "HEALTH_RECORD_VIEWED", actorUserId: "admin-1", metadata: { viewerKind: "SYSTEM_ADMIN" } });
    await expect(saveHealthRecord(admin, "club-a", "member-1", syntheticRecord, now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(confirmHealthRecord(admin, "club-a", "member-1", now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createHealthRecordLink(admin, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: "p@example.test" }, now)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("records the act-as id when a system administrator is acting as a director", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.audit = [];
    grantBreakGlass("admin-1", "person-1");
    await viewHealthRecord({ kind: "SYSTEM_ADMIN", userId: "admin-1", actAsId: "act-1" }, "club-a", "member-1", now);
    expect(state.audit[0]!.metadata).toMatchObject({ viewerKind: "SYSTEM_ADMIN", actAsId: "act-1" });
  });

  it("lets the health role view an attendee of its own event only, inside the window, and never edit", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.audit = [];
    const view = await viewHealthRecord(staff, "club-a", "member-1", now, { eventId: "event-1" });
    expect(view.canEdit).toBe(false);
    expect(state.audit[0]).toMatchObject({ actorUserId: "staff-1", metadata: { viewerKind: "HEALTH_ROLE", eventId: "event-1" } });
    expect(state.audit[0]).not.toHaveProperty("eventId");
    // Another event's attendee, no event named, and an event the role does not cover.
    state.eventRegistrations.push({ ...state.eventRegistrations[0]!, eventId: "event-2" });
    await expect(viewHealthRecord(staff, "club-a", "member-1", now, { eventId: "event-2" })).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    await expect(viewHealthRecord(staff, "club-a", "member-1", now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    await expect(viewHealthRecord(staff, "club-a", "member-1", new Date("2026-11-11T12:00:00Z"), { eventId: "event-1" })).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    await expect(saveHealthRecord(staff, "club-a", "member-1", syntheticRecord, now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(healthSummariesForMembers(staff, "club-a", ["member-1"], now)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("does not save without a valid consented record, and an error never echoes a value", async () => {
    const error = await saveHealthRecord(leader, "club-a", "member-1", { ...syntheticRecord, consentPhotocopy: false }, now).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HealthRecordError);
    for (const marker of healthMarkers) expect(String((error as Error).message) + JSON.stringify((error as HealthRecordError).issues)).not.toContain(marker);
    expect(state.records).toHaveLength(0);
  });

  it("refuses to save when the encryption key is missing", async () => {
    delete state.env.SECRET_ENCRYPTION_KEY;
    await expect(saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now)).rejects.toMatchObject({ code: "ENCRYPTION_NOT_CONFIGURED" });
    expect(state.records).toHaveLength(0);
    state.env.SECRET_ENCRYPTION_KEY = "a-synthetic-encryption-key-for-health-record-tests";
  });
});

describe("the parent private link", () => {
  beforeEach(resetState);

  async function sendLink() {
    const created = await createHealthRecordLink(leader, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: " Parent@Example.test " }, now);
    // Delivery mints the token and stores only its hash.
    const delivered = await prepareHealthRecordLinkBodyForDelivery({ messageId: created.messageId, bodyText: state.outbox[0]!.bodyTextSnapshot as string, now });
    const url = delivered.bodyText.match(/https:\/\/\S+/)![0];
    return { created, token: decodeURIComponent(url.split("/health-records/")[1]!) };
  }

  it("queues one email whose body holds a sentinel, no token, no child and no health text", async () => {
    await createHealthRecordLink(leader, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: "parent@example.test" }, now);
    expect(state.outbox).toHaveLength(1);
    const message = state.outbox[0]!;
    expect(message.templateKey).toBe("HEALTH_RECORD_LINK");
    expect(message.bodyTextSnapshot).toContain("{{health_record_link}}");
    expect(message.bodyTextSnapshot).not.toContain("Casey");
    expect(message.bodyTextSnapshot).not.toMatch(/https?:\/\//);
    expect(state.links[0]!.tokenHash).toBeNull();
    expect(JSON.stringify(state.audit)).not.toContain("parent@example.test");
  });

  it("submits once: the second use of the same link fails and nothing more is stored", async () => {
    const { token } = await sendLink();
    expect(state.links[0]!.tokenHash).toBe(hashOpaqueToken(token));
    const page = await resolveHealthLinkForFill(token, now);
    expect(page).toMatchObject({ clubName: "Synthetic Pathfinders", memberFirstName: "Casey" });
    expect(JSON.stringify(page)).not.toContain("Sample");

    await submitHealthRecordViaLink(token, syntheticRecord, now);
    expect(state.records).toHaveLength(1);
    expect(state.records[0]).toMatchObject({ lastEnteredVia: "LINK", confirmedClubYear: "2026-27" });
    expect(state.links[0]).toMatchObject({ status: "USED", tokenHash: null });
    const fieldCount = state.fields.length;
    await expect(submitHealthRecordViaLink(token, { ...syntheticRecord, medications: "Synthetic replay" }, now)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    await expect(resolveHealthLinkForFill(token, now)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    expect(state.fields).toHaveLength(fieldCount);
    expect(state.audit.filter((entry) => entry.action === "HEALTH_RECORD_LINK_SUBMITTED")).toHaveLength(1);
    expect(JSON.stringify(state.audit)).not.toContain("Synthetic medication note");
  });

  it("refuses an expired, withdrawn or malformed link with the same answer", async () => {
    const { token, created } = await sendLink();
    const later = new Date(created.expiresAt.getTime() + 1000);
    await expect(resolveHealthLinkForFill(token, later)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    await expect(submitHealthRecordViaLink(token, syntheticRecord, later)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    await expect(resolveHealthLinkForFill("short", now)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    await revokeHealthRecordLink(leader, "club-a", created.linkId, now);
    await expect(resolveHealthLinkForFill(token, now)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    expect(state.records).toHaveLength(0);
  });

  it("makes a new link withdraw the earlier open one, and another club cannot withdraw it", async () => {
    const first = await createHealthRecordLink(leader, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: "a@example.test" }, now);
    await createHealthRecordLink(leader, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: "b@example.test" }, now);
    expect(state.links.find((link) => link.id === first.linkId)!.status).toBe("REVOKED");
    await expect(revokeHealthRecordLink(otherLeader, "club-a", state.links[1]!.id as string, now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
  });

  it("does not send a link when email is not configured", async () => {
    state.emailConfigured = false;
    await expect(createHealthRecordLink(leader, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: "a@example.test" }, now)).rejects.toMatchObject({ code: "EMAIL_NOT_CONFIGURED" });
    expect(state.outbox).toHaveLength(0);
  });
});

describe("the Area Coordinator's event-scoped view", () => {
  beforeEach(async () => {
    resetState();
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.audit = [];
  });

  it("opens an event attendee's full record inside the window, audited with the event and member ids and no health text", async () => {
    const view = await viewHealthRecord(coordinator, "club-a", "member-1", now, { eventId: "event-1" });
    expect(view.values.medications).toBe("Synthetic medication note");
    expect(view.canEdit).toBe(false);
    expect(state.audit).toHaveLength(1);
    expect(state.audit[0]).toMatchObject({
      action: "HEALTH_RECORD_VIEWED",
      metadata: { viewerKind: "AREA_COORDINATOR", actorAttendeeAccountId: "acct-coord", eventId: "event-1", rosterMemberId: "member-1", organizationId: "club-a" },
    });
    // The event id lives in the metadata only: a top-level eventId would list the view in the event staff's audit log.
    expect(state.audit[0]).not.toHaveProperty("eventId");
    for (const marker of healthMarkers) expect(JSON.stringify(state.audit)).not.toContain(marker);
  });

  it("refuses an unpublished event's attendee, with the same not-found as every other miss", async () => {
    state.eventRegistrations[0]!.event.isPublished = false;
    const error = await viewHealthRecord(coordinator, "club-a", "member-1", now, { eventId: "event-1" }).catch((caught: unknown) => caught);
    const roster = await viewHealthRecord(coordinator, "club-a", "member-x", now, { eventId: "event-1" }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect((error as Error).message).toBe((roster as Error).message);
  });

  it("opens a record through the event's last day, and not the day after (#923)", async () => {
    // The event ends Sunday 2026-10-11 at 1:00 pm Central.
    await expect(viewHealthRecord(coordinator, "club-a", "member-1", new Date("2026-10-11T23:30:00-05:00"), { eventId: "event-1" })).resolves.toBeTruthy();
    await expect(viewHealthRecord(coordinator, "club-a", "member-1", new Date("2026-10-12T00:30:00-05:00"), { eventId: "event-1" })).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    await expect(viewHealthRecord(coordinator, "club-a", "member-1", new Date("2026-11-10T12:00:00Z"), { eventId: "event-1" })).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
  });

  it("refuses a member who is not an attendee of that event, another event, or a cancelled registration", async () => {
    state.eventRegistrations[0]!.attendeePersonIds = ["someone-else"];
    await expect(viewHealthRecord(coordinator, "club-a", "member-1", now, { eventId: "event-1" })).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    state.eventRegistrations[0]!.attendeePersonIds = ["person-1"];
    await expect(viewHealthRecord(coordinator, "club-a", "member-1", now, { eventId: "event-2" })).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    state.eventRegistrations[0]!.status = "CANCELLED";
    await expect(viewHealthRecord(coordinator, "club-a", "member-1", now, { eventId: "event-1" })).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect(refusals()).toEqual(Array(3).fill(["HEALTH_RECORD_ACCESS_REFUSED", "OUTSIDE_EVENT_SCOPE"]));
  });

  it("refuses without an event id: there is no general browsing", async () => {
    await expect(viewHealthRecord(coordinator, "club-a", "member-1", now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    await expect(healthSummariesForMembers(coordinator, "club-a", ["member-1"], now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(refusals()).toEqual([["HEALTH_RECORD_ACCESS_REFUSED", "OUTSIDE_EVENT_SCOPE"], ["HEALTH_RECORD_ACCESS_REFUSED", "ROLE_NOT_ALLOWED"]]);
  });

  it("refuses a registration of another club for the same person", async () => {
    state.eventRegistrations[0]!.organizationId = "club-b";
    await expect(viewHealthRecord(coordinator, "club-a", "member-1", now, { eventId: "event-1" })).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
  });

  it("never lets a coordinator edit, confirm or send links", async () => {
    await expect(saveHealthRecord(coordinator, "club-a", "member-1", syntheticRecord, now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(confirmHealthRecord(coordinator, "club-a", "member-1", now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createHealthRecordLink(coordinator, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: "p@example.test" }, now)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("is not found when the feature is off", async () => {
    state.env.HEALTH_RECORDS_ENABLED = false;
    await expect(viewHealthRecord(coordinator, "club-a", "member-1", now, { eventId: "event-1" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("an older year's parent link and removal", () => {
  beforeEach(resetState);

  async function sendLinkForMember(memberId: string, at: Date) {
    const created = await createHealthRecordLink(leader, { organizationId: "club-a", rosterMemberId: memberId, recipientEmail: "parent@example.test" }, at);
    const delivered = await prepareHealthRecordLinkBodyForDelivery({ messageId: created.messageId, bodyText: state.outbox.at(-1)!.bodyTextSnapshot as string, now: at });
    return decodeURIComponent(delivered.bodyText.match(/https:\/\/\S+/)![0].split("/health-records/")[1]!);
  }

  it("writes to the person's current-year row and never moves the record back onto the old one", async () => {
    const token = await sendLinkForMember("member-1", now);
    // The club year turns over after the link was sent.
    state.members[0]!.clubYear = "2025-26";
    state.members.push({ ...state.members[0]!, id: "member-2", clubYear: "2026-27" });
    await submitHealthRecordViaLink(token, syntheticRecord, now);
    expect(state.records).toHaveLength(1);
    expect(state.records[0]!.rosterMemberId).toBe("member-2");
    expect(state.audit.at(-1)!.metadata).toMatchObject({ rosterMemberId: "member-2" });
  });

  it("refuses it with the generic answer when the person has no current-year row", async () => {
    const token = await sendLinkForMember("member-1", now);
    state.members[0]!.clubYear = "2025-26";
    await expect(submitHealthRecordViaLink(token, syntheticRecord, now)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE", message: "This private link is invalid or no longer active." });
    await expect(resolveHealthLinkForFill(token, now)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    expect(state.records).toHaveLength(0);
    expect(state.links[0]!.status).toBe("OPEN");
  });
});

describe("delivery when the feature is switched off", () => {
  beforeEach(resetState);

  it("retires the link and fails the message without minting a token", async () => {
    const created = await createHealthRecordLink(leader, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: "parent@example.test" }, now);
    state.env.HEALTH_RECORDS_ENABLED = false;
    await expect(prepareHealthRecordLinkBodyForDelivery({ messageId: created.messageId, bodyText: state.outbox[0]!.bodyTextSnapshot as string, now })).rejects.toThrow(/switched off/);
    expect(state.links[0]).toMatchObject({ status: "REVOKED", tokenHash: null });
  });
});

describe("two first saves racing", () => {
  beforeEach(resetState);

  it("retries once after a unique-key conflict, then answers a friendly conflict", async () => {
    const original = client.healthRecord.create;
    let calls = 0;
    client.healthRecord.create = async (args: { data: Row }) => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error("unique"), { code: "P2002" });
      return original(args);
    };
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    expect(calls).toBe(2);
    expect(state.records).toHaveLength(1);

    resetState();
    client.healthRecord.create = async () => {
      throw Object.assign(new Error("unique"), { code: "P2002" });
    };
    await expect(saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now)).rejects.toMatchObject({ code: "CONFLICT" });
    client.healthRecord.create = original;
  });
});

describe("the neutral record-exists marker", () => {
  beforeEach(resetState);

  it("means only that a record exists, whether or not it holds a clinical note", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", { ...syntheticRecord, hasAllergies: "NO", allergyDetails: "", medications: "", medicalRestrictions: "" }, now);
    expect(state.records[0]!.hasHealthNote).toBe(false);
    expect(await healthRecordFlagsForRoster("club-a", ["member-1", "member-2"])).toEqual({ "member-1": true });
  });

  it("finds a record still on an earlier year's row, by person within the club", async () => {
    state.members[0]!.clubYear = "2025-26";
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, new Date("2025-10-05T15:00:00Z"));
    state.members.push({ ...state.members[0]!, id: "member-2", clubYear: "2026-27" });
    state.members.push({ ...state.members[0]!, id: "member-3", personId: "person-3", clubYear: "2026-27" });
    expect(await healthRecordFlagsForRoster("club-a", ["member-2", "member-3"])).toEqual({ "member-2": true });
  });

  it("returns nothing when the feature is off", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.env.HEALTH_RECORDS_ENABLED = false;
    expect(await healthRecordFlagsForRoster("club-a", ["member-1"])).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// Owner decisions of 2026-10-14 (#923).


const registrar: HealthViewer = { kind: "CLUB_REGISTRAR", organizationId: "club-a", accountId: "acct-reg" };
const otherRegistrar: HealthViewer = { kind: "CLUB_REGISTRAR", organizationId: "club-b", accountId: "acct-reg-b" };

describe("a Registrar can enter a health record but never read one (#923)", () => {
  beforeEach(resetState);

  it("creates a record from the paper form, sealed, with an audited save that holds no health value", async () => {
    await expect(saveHealthRecord(registrar, "club-a", "member-1", syntheticRecord, now)).resolves.toMatchObject({ status: "CURRENT" });
    expect(state.records).toHaveLength(1);
    expect(state.records[0]!.lastConfirmedAt).toEqual(now);
    for (const marker of healthMarkers) expect(JSON.stringify([state.records, state.fields])).not.toContain(marker);
    expect(state.audit).toHaveLength(1);
    expect(state.audit[0]).toMatchObject({
      action: "HEALTH_RECORD_CREATED",
      entityType: "HealthRecord",
      metadata: { viewerKind: "CLUB_REGISTRAR", actorAttendeeAccountId: "acct-reg", organizationId: "club-a", rosterMemberId: "member-1" },
    });
    for (const marker of healthMarkers) expect(JSON.stringify(state.audit)).not.toContain(marker);
  });

  it("refuses a Registrar's save when a record already exists: a plain message, no value, nothing changed, audited with ids only", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    const before = JSON.stringify([state.records, state.fields]);
    state.audit = [];
    const error = await saveHealthRecord(registrar, "club-a", "member-1", { ...syntheticRecord, medications: "Synthetic registrar note" }, now).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HealthRecordError);
    expect(error).toMatchObject({ code: "RECORD_EXISTS", message: "A health record is already on file. The director or a deputy can update it." });
    for (const marker of [...healthMarkers, "Synthetic registrar note"]) expect(JSON.stringify(error) + (error as Error).message).not.toContain(marker);
    expect(JSON.stringify([state.records, state.fields])).toBe(before);
    expect(state.audit.map((entry) => entry.action)).toEqual(["HEALTH_RECORD_SAVE_REFUSED"]);
    expect(state.audit[0]).toMatchObject({
      entityId: "member-1",
      metadata: { viewerKind: "CLUB_REGISTRAR", actorAttendeeAccountId: "acct-reg", organizationId: "club-a", rosterMemberId: "member-1", reason: "RECORD_EXISTS" },
    });
    for (const marker of [...healthMarkers, "Synthetic registrar note"]) expect(JSON.stringify(state.audit)).not.toContain(marker);
  });

  it("refuses a Registrar even for an earlier club year's record of the same person", async () => {
    state.members.push({ ...state.members[0], id: "member-old", clubYear: "2025-26" });
    state.records.push({ id: "rec-old", organizationId: "club-a", rosterMemberId: "member-old", confirmedClubYear: "2025-26" });
    await expect(saveHealthRecord(registrar, "club-a", "member-1", syntheticRecord, now)).rejects.toMatchObject({ code: "RECORD_EXISTS" });
    expect(state.records).toHaveLength(1);
  });

  it("lets the director or a deputy keep updating an existing record", async () => {
    await saveHealthRecord(registrar, "club-a", "member-1", syntheticRecord, now);
    state.audit = [];
    await expect(saveHealthRecord(leader, "club-a", "member-1", { ...syntheticRecord, medications: "Synthetic director note" }, now)).resolves.toMatchObject({ status: "CURRENT" });
    expect(state.records).toHaveLength(1);
    expect(state.audit.map((entry) => entry.action)).toEqual(["HEALTH_RECORD_UPDATED"]);
    expect((await viewHealthRecord(leader, "club-a", "member-1", now)).values.medications).toBe("Synthetic director note");
  });

  it("retries a lost create race and then refuses the Registrar, since the winner's record now exists", async () => {
    const realCreate = client.healthRecord.create;
    let raced = false;
    client.healthRecord.create = async (args: { data: Row }) => {
      if (!raced) {
        raced = true;
        // The other save's record lands first; ours then hits the unique key.
        await realCreate({ data: { id: "winner", organizationId: "club-a", rosterMemberId: "member-1", confirmedClubYear: "2026-27" } });
        throw Object.assign(new Error("unique"), { code: "P2002" });
      }
      return realCreate(args);
    };
    try {
      await expect(saveHealthRecord(registrar, "club-a", "member-1", syntheticRecord, now)).rejects.toMatchObject({ code: "RECORD_EXISTS" });
    } finally {
      client.healthRecord.create = realCreate;
    }
    expect(state.records.map((record) => record.id)).toEqual(["winner"]);
  });

  it("refuses every read, audits the refusal with ids only, and opens nothing", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.audit = [];
    state.prismaTouched.mockClear();
    await expect(viewHealthRecord(registrar, "club-a", "member-1", now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(healthSummariesForMembers(registrar, "club-a", ["member-1"], now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.prismaTouched).not.toHaveBeenCalled();
    expect(state.audit.map((entry) => entry.action)).toEqual(["HEALTH_RECORD_ACCESS_REFUSED", "HEALTH_RECORD_ACCESS_REFUSED"]);
    expect(state.audit[0]).toMatchObject({ metadata: { viewerKind: "CLUB_REGISTRAR", organizationId: "club-a", rosterMemberId: "member-1", reason: "WRITE_ONLY_ROLE" } });
    for (const marker of healthMarkers) expect(JSON.stringify(state.audit)).not.toContain(marker);
  });

  it("never confirms a record or sends, lists or withdraws parent links", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    await expect(confirmHealthRecord(registrar, "club-a", "member-1", now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createHealthRecordLink(registrar, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: "p@example.test" }, now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(listHealthRecordLinks(registrar, "club-a", "member-1", now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(revokeHealthRecordLink(registrar, "club-a", "link-1", now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.links).toHaveLength(0);
  });

  it("is not found for another club, for reads and writes alike", async () => {
    await expect(saveHealthRecord(otherRegistrar, "club-a", "member-1", syntheticRecord, now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    await expect(viewHealthEntryStatus(otherRegistrar, "club-a", "member-1", now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect(state.records).toHaveLength(0);
    expect(state.audit.map((entry) => entry.action)).toEqual(["HEALTH_RECORD_SAVE_REFUSED", "HEALTH_RECORD_ACCESS_REFUSED"]);
  });

  it("never opens a stored value, even to compare, when a typed answer fails validation", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.prismaTouched.mockClear();
    const error = await saveHealthRecord(registrar, "club-a", "member-1", { ...syntheticRecord, phone: "not a phone" }, now).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "VALIDATION_FAILED" });
    expect(state.prismaTouched).not.toHaveBeenCalled();
    expect(JSON.stringify(error)).not.toContain("not a phone");
  });

  it("shows only that a record exists, and its status, never a value or a date", async () => {
    const before = await viewHealthEntryStatus(registrar, "club-a", "member-1", now);
    expect(before).toMatchObject({ exists: false, status: "NONE", member: { firstName: "Casey" } });
    await saveHealthRecord(registrar, "club-a", "member-1", syntheticRecord, now);
    const after = await viewHealthEntryStatus(registrar, "club-a", "member-1", now);
    expect(after).toMatchObject({ exists: true, status: "CURRENT" });
    expect(Object.keys(after).sort()).toEqual(["club", "consentText", "consentVersion", "exists", "member", "status"]);
    for (const marker of healthMarkers) expect(JSON.stringify(after)).not.toContain(marker);
    state.records[0]!.confirmedClubYear = "2025-26";
    expect((await viewHealthEntryStatus(registrar, "club-a", "member-1", now)).status).toBe("NEEDS_UPDATE");
    expect(await healthEntryStatusesForMembers(registrar, "club-a", ["member-1", "member-2"], now)).toEqual({
      "member-1": { status: "NEEDS_UPDATE" },
      "member-2": { status: "NONE" },
    });
    // An earlier club year's record of the same person counts as on file.
    state.members.push({ ...state.members[0], id: "member-next", clubYear: "2027-28" });
    expect((await healthEntryStatusesForMembers(registrar, "club-a", ["member-next"], now))["member-next"]).toEqual({ status: "NEEDS_UPDATE" });
  });

  it("leaves the entry status and list to the Registrar: a director or system administrator uses the record itself", async () => {
    await expect(viewHealthEntryStatus(leader, "club-a", "member-1", now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(healthEntryStatusesForMembers(admin, "club-a", ["member-1"], now)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("keeps directors and deputies exactly as before: read, write, confirm, summaries, links", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    expect((await viewHealthRecord(leader, "club-a", "member-1", now)).canEdit).toBe(true);
    expect((await healthSummariesForMembers(leader, "club-a", ["member-1"], now))["member-1"]).toEqual({ status: "CURRENT", hasHealthNote: true });
    await expect(confirmHealthRecord(leader, "club-a", "member-1", now)).resolves.toMatchObject({ status: "CURRENT" });
    await expect(createHealthRecordLink(leader, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: "p@example.test" }, now)).resolves.toBeTruthy();
  });

  it("stays off with the feature off: nothing is read, stored or audited", async () => {
    state.env.HEALTH_RECORDS_ENABLED = false;
    state.prismaTouched.mockClear();
    await expect(saveHealthRecord(registrar, "club-a", "member-1", syntheticRecord, now)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(viewHealthEntryStatus(registrar, "club-a", "member-1", now)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(healthEntryStatusesForMembers(registrar, "club-a", ["member-1"], now)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(state.prismaTouched).not.toHaveBeenCalled();
    expect(state.records).toHaveLength(0);
    expect(state.audit).toHaveLength(0);
  });
});

describe("the one-time privacy acknowledgment (#923)", () => {
  beforeEach(() => {
    resetState();
    state.ackAll = false;
  });

  const everyone: Array<[string, HealthViewer]> = [
    ["a director or deputy", leader],
    ["a Registrar", registrar],
    ["an Area Coordinator", coordinator],
    ["the event health role", staff],
    ["a system administrator", admin],
  ];

  it.each(everyone)("refuses %s everything until they acknowledge, then lets them in", async (_name, viewer) => {
    // A record exists, so a refused read would have something to open. (Not for a Registrar, who may only create.)
    state.ackAll = true;
    if (viewer.kind !== "CLUB_REGISTRAR") await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.ackAll = false;
    state.audit = [];
    state.prismaTouched.mockClear();
    const attempt = () => (viewer.kind === "CLUB_REGISTRAR"
      ? saveHealthRecord(viewer, "club-a", "member-1", syntheticRecord, now)
      : viewHealthRecord(viewer, "club-a", "member-1", now, { eventId: "event-1" }));
    await expect(attempt()).rejects.toMatchObject({ code: "ACKNOWLEDGMENT_REQUIRED" });
    // Nothing was opened, written or audited as a view.
    expect(state.audit).toHaveLength(0);
    expect(state.prismaTouched).not.toHaveBeenCalled();

    await recordHealthPrivacyAcknowledgment(viewer, now);
    // A system administrator also needs break-glass for a live record (#929).
    if (viewer.kind === "SYSTEM_ADMIN") grantBreakGlass(viewer.userId, "person-1");
    await expect(attempt()).resolves.toBeTruthy();
  });

  it("asks leaders again for every other entry point too: confirm, summaries and links", async () => {
    for (const attempt of [
      () => confirmHealthRecord(leader, "club-a", "member-1", now),
      () => healthSummariesForMembers(leader, "club-a", ["member-1"], now),
      () => createHealthRecordLink(leader, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: "p@example.test" }, now),
      () => listHealthRecordLinks(leader, "club-a", "member-1", now),
      () => revokeHealthRecordLink(leader, "club-a", "link-1", now),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ code: "ACKNOWLEDGMENT_REQUIRED" });
    }
    await expect(viewHealthEntryStatus(registrar, "club-a", "member-1", now)).rejects.toMatchObject({ code: "ACKNOWLEDGMENT_REQUIRED" });
    await expect(healthEntryStatusesForMembers(registrar, "club-a", ["member-1"], now)).rejects.toMatchObject({ code: "ACKNOWLEDGMENT_REQUIRED" });
  });

  it("stores one row per person and wording version: staff by user, everyone else by attendee account", async () => {
    await recordHealthPrivacyAcknowledgment(admin, now);
    await recordHealthPrivacyAcknowledgment(leader, now);
    expect(state.acks).toEqual([
      expect.objectContaining({ userId: "admin-1", version: HEALTH_PRIVACY_ACK_VERSION, acknowledgedAt: now }),
      expect.objectContaining({ attendeeAccountId: "acct-1", version: HEALTH_PRIVACY_ACK_VERSION, acknowledgedAt: now }),
    ]);
    // One person's acknowledgment is not another's.
    await expect(viewHealthRecord(coordinator, "club-a", "member-1", now, { eventId: "event-1" })).rejects.toMatchObject({ code: "ACKNOWLEDGMENT_REQUIRED" });
  });

  it("is idempotent: a second acknowledgment changes nothing and is not audited twice", async () => {
    await expect(recordHealthPrivacyAcknowledgment(leader, now)).resolves.toMatchObject({ alreadyAcknowledged: false });
    await expect(recordHealthPrivacyAcknowledgment(leader, now)).resolves.toMatchObject({ alreadyAcknowledged: true });
    expect(state.acks).toHaveLength(1);
    expect(state.audit.filter((entry) => entry.action === "HEALTH_PRIVACY_ACKNOWLEDGED")).toHaveLength(1);
  });

  it("requires acknowledging again when the wording version changes", async () => {
    state.acks.push({ id: "old", attendeeAccountId: "acct-1", version: "health-privacy-ack-2020-01" });
    state.acks.push({ id: "old-2", userId: "admin-1", version: "health-privacy-ack-2020-01" });
    await expect(viewHealthRecord(leader, "club-a", "member-1", now)).rejects.toMatchObject({ code: "ACKNOWLEDGMENT_REQUIRED" });
    await expect(viewHealthRecord(admin, "club-a", "member-1", now)).rejects.toMatchObject({ code: "ACKNOWLEDGMENT_REQUIRED" });
    await recordHealthPrivacyAcknowledgment(leader, now);
    await expect(viewHealthRecord(leader, "club-a", "member-1", now)).resolves.toBeTruthy();
    expect(state.acks).toHaveLength(3);
  });

  it("audits the acknowledgment with the viewer kind and version only", async () => {
    await recordHealthPrivacyAcknowledgment(registrar, now);
    expect(state.audit).toHaveLength(1);
    expect(state.audit[0]).toMatchObject({
      action: "HEALTH_PRIVACY_ACKNOWLEDGED",
      metadata: { viewerKind: "CLUB_REGISTRAR", version: HEALTH_PRIVACY_ACK_VERSION, actorAttendeeAccountId: "acct-reg" },
    });
    for (const marker of healthMarkers) expect(JSON.stringify(state.audit)).not.toContain(marker);
  });

  it("is switched off with the feature: recording stores nothing", async () => {
    state.env.HEALTH_RECORDS_ENABLED = false;
    await expect(recordHealthPrivacyAcknowledgment(leader, now)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(state.acks).toHaveLength(0);
    expect(state.audit).toHaveLength(0);
  });
});

describe("break-glass for a system administrator's live read (#929)", () => {
  const HOUR = 3_600_000;
  const actingAdmin: HealthViewer = { kind: "SYSTEM_ADMIN", userId: "admin-1", actAsId: "act-1" };

  beforeEach(async () => {
    resetState();
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.audit = [];
  });

  it("refuses a read without a grant with BREAK_GLASS_REQUIRED, opens nothing, and audits ids and a reason only", async () => {
    await expect(viewHealthRecord(admin, "club-a", "member-1", now)).rejects.toMatchObject({ code: "BREAK_GLASS_REQUIRED" });
    expect(state.audit).toHaveLength(1);
    expect(state.audit[0]).toMatchObject({
      actorUserId: "admin-1",
      action: "HEALTH_RECORD_ACCESS_REFUSED",
      metadata: { viewerKind: "SYSTEM_ADMIN", organizationId: "club-a", rosterMemberId: "member-1", personId: "person-1", attempted: "VIEW_RECORD", reason: "BREAK_GLASS_REQUIRED" },
    });
    for (const marker of healthMarkers) expect(JSON.stringify(state.audit)).not.toContain(marker);
    expect(state.uses).toHaveLength(0);
  });

  it("allows the read during a grant, and records the use next to the audit row", async () => {
    const grantId = grantBreakGlass("admin-1", "person-1");
    const view = await viewHealthRecord(admin, "club-a", "member-1", now);
    expect(view.values.medications).toBe("Synthetic medication note");
    expect(state.uses).toEqual([expect.objectContaining({ grantId, userId: "admin-1", personId: "person-1", kind: "LIVE_RECORD" })]);
    expect(state.audit[0]).toMatchObject({ action: "HEALTH_RECORD_VIEWED", actorUserId: "admin-1", metadata: { viewerKind: "SYSTEM_ADMIN", grantId, personId: "person-1" } });
    for (const marker of healthMarkers) expect(JSON.stringify(state.audit)).not.toContain(marker);
  });

  it("refuses once the grant is 24 hours old, and just before that still allows it", async () => {
    grantBreakGlass("admin-1", "person-1", new Date(now.getTime() + 24 * HOUR));
    await expect(viewHealthRecord(admin, "club-a", "member-1", new Date(now.getTime() + 24 * HOUR - 1000))).resolves.toBeTruthy();
    await expect(viewHealthRecord(admin, "club-a", "member-1", new Date(now.getTime() + 24 * HOUR))).rejects.toMatchObject({ code: "BREAK_GLASS_REQUIRED" });
    await expect(viewHealthRecord(admin, "club-a", "member-1", new Date(now.getTime() + 25 * HOUR))).rejects.toMatchObject({ code: "BREAK_GLASS_REQUIRED" });
  });

  it("does not accept another administrator's grant, or one for another person", async () => {
    grantBreakGlass("admin-2", "person-1");
    grantBreakGlass("admin-1", "person-other");
    await expect(viewHealthRecord(admin, "club-a", "member-1", now)).rejects.toMatchObject({ code: "BREAK_GLASS_REQUIRED" });
  });

  it("does not let acting as a director bypass it, and records the act-as id on the refusal and the use", async () => {
    await expect(viewHealthRecord(actingAdmin, "club-a", "member-1", now)).rejects.toMatchObject({ code: "BREAK_GLASS_REQUIRED" });
    expect(state.audit[0]).toMatchObject({ action: "HEALTH_RECORD_ACCESS_REFUSED", metadata: { actAsId: "act-1", reason: "BREAK_GLASS_REQUIRED" } });
    grantBreakGlass("admin-1", "person-1");
    await viewHealthRecord(actingAdmin, "club-a", "member-1", now);
    expect(state.audit[1]).toMatchObject({ action: "HEALTH_RECORD_VIEWED", metadata: { actAsId: "act-1" } });
    expect(state.uses).toHaveLength(1);
  });

  it("gates a member who has no person row too: no grant can exist, so the read is refused", async () => {
    state.members[0]!.personId = null;
    await expect(viewHealthRecord(admin, "club-a", "member-1", now)).rejects.toMatchObject({ code: "BREAK_GLASS_REQUIRED" });
  });

  it("does not gate a person with no record: nothing is opened", async () => {
    state.records = [];
    state.fields = [];
    const view = await viewHealthRecord(admin, "club-a", "member-1", now);
    expect(view.status).toBe("NONE");
    expect(state.uses).toHaveLength(0);
  });

  it("does not ask directors, deputies or the health role for break-glass", async () => {
    await expect(viewHealthRecord(leader, "club-a", "member-1", now)).resolves.toBeTruthy();
    await expect(viewHealthRecord(staff, "club-a", "member-1", now, { eventId: "event-1" })).resolves.toBeTruthy();
    expect(state.uses).toHaveLength(0);
  });

  it("shows an administrator the has-a-note flag only for people with a grant", async () => {
    expect((await healthSummariesForMembers(admin, "club-a", ["member-1"], now))["member-1"]).toEqual({ status: "CURRENT", hasHealthNote: false });
    grantBreakGlass("admin-1", "person-1");
    expect((await healthSummariesForMembers(admin, "club-a", ["member-1"], now))["member-1"]).toEqual({ status: "CURRENT", hasHealthNote: true });
  });

  it("with the feature off answers not found before any grant is looked up", async () => {
    state.env.HEALTH_RECORDS_ENABLED = false;
    await expect(viewHealthRecord(admin, "club-a", "member-1", now)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(viewHealthRecord(actingAdmin, "club-a", "member-1", now)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(healthSummariesForMembers(admin, "club-a", ["member-1"], now)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(state.audit).toHaveLength(0);
    expect(state.uses).toHaveLength(0);
  });
});

describe("a record imported from the 2026 online form (#878)", () => {
  beforeEach(() => {
    resetState();
    // As the import writes it: sealed fields, no confirmed club year, the plain imported marker.
    state.records = [{ id: "imported-1", organizationId: "club-a", rosterMemberId: "member-1", confirmedClubYear: null, hasHealthNote: true, lastEnteredVia: null, importedAt: now }];
    state.fields = [];
  });

  it("reads Needs update and tells the director it came from the old form, until they confirm it", async () => {
    const before = await viewHealthRecord(leader, "club-a", "member-1", now);
    expect(before.status).toBe("NEEDS_UPDATE");
    expect(before.importedForReview).toBe(true);
    await confirmHealthRecord(leader, "club-a", "member-1", now);
    expect(state.records[0]).toMatchObject({ confirmedClubYear: "2026-27", importedAt: null });
    const after = await viewHealthRecord(leader, "club-a", "member-1", now);
    expect(after).toMatchObject({ status: "CURRENT", importedForReview: false });
  });

  it("shows the imported consent from the 2026 online form, and keeps it when the director confirms", async () => {
    const { sealHealthField } = await import("@/modules/health-records/crypto");
    const consent = { version: "cognito-pathfinder-health-record-2026", emergencyTreatment: true, activities: true, photocopy: true, agreedOn: "2026-09-20", importedFromOnlineForm: true };
    state.fields = [
      { recordId: "imported-1", fieldKey: "consent", sealedValue: sealHealthField("imported-1", "consent", consent) },
      { recordId: "imported-1", fieldKey: "signature", sealedValue: sealHealthField("imported-1", "signature", { typedName: "", signedOn: "2026-09-20" }) },
    ];
    const before = JSON.stringify(state.fields);
    expect((await viewHealthRecord(leader, "club-a", "member-1", now)).values.consent).toEqual(consent);
    await confirmHealthRecord(leader, "club-a", "member-1", now);
    expect(JSON.stringify(state.fields)).toBe(before);
    const after = await viewHealthRecord(leader, "club-a", "member-1", now);
    expect(after.values.consent).toEqual(consent);
    expect(after.status).toBe("CURRENT");
  });

  it("holds no consent for an imported record whose form was not signed, and confirm creates none", async () => {
    state.fields = [];
    expect((await viewHealthRecord(leader, "club-a", "member-1", now)).values).not.toHaveProperty("consent");
    await confirmHealthRecord(leader, "club-a", "member-1", now);
    expect(state.fields).toEqual([]);
    expect((await viewHealthRecord(leader, "club-a", "member-1", now)).values).not.toHaveProperty("consent");
  });

  it("is reviewed by a director's save as well, which clears the marker", async () => {
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    expect(state.records[0]).toMatchObject({ importedAt: null, confirmedClubYear: "2026-27" });
    expect((await viewHealthRecord(leader, "club-a", "member-1", now)).importedForReview).toBe(false);
  });

  it("replaces the imported consent with the standard one when a director saves over the record", async () => {
    const { sealHealthField, openHealthField } = await import("@/modules/health-records/crypto");
    state.fields = [{ recordId: "imported-1", fieldKey: "consent", sealedValue: sealHealthField("imported-1", "consent", { version: "cognito-pathfinder-health-record-2026", emergencyTreatment: true, activities: true, photocopy: true, agreedOn: "", importedFromOnlineForm: true }) }];
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    const stored = state.fields.find((field) => field.fieldKey === "consent")!;
    const consent = openHealthField("imported-1", "consent", stored.sealedValue) as Record<string, unknown>;
    expect(consent.version).toBe("pathfinder-health-record-2026");
    expect(consent).not.toHaveProperty("importedFromOnlineForm");
    expect(consent).toMatchObject({ emergencyTreatment: true, activities: true, photocopy: true, agreedOn: "2026-10-05" });
  });

  it("replaces the imported consent with the standard one when the parent submits through the private link", async () => {
    const { sealHealthField, openHealthField } = await import("@/modules/health-records/crypto");
    state.fields = [{ recordId: "imported-1", fieldKey: "consent", sealedValue: sealHealthField("imported-1", "consent", { version: "cognito-pathfinder-health-record-2026", importedFromOnlineForm: true }) }];
    const created = await createHealthRecordLink(leader, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: "parent@example.test" }, now);
    const delivered = await prepareHealthRecordLinkBodyForDelivery({ messageId: created.messageId, bodyText: state.outbox[0]!.bodyTextSnapshot as string, now });
    const token = decodeURIComponent(delivered.bodyText.match(/https:\/\/\S+/)![0].split("/health-records/")[1]!);
    await submitHealthRecordViaLink(token, syntheticRecord, now);
    const stored = state.fields.filter((field) => field.recordId === "imported-1" && field.fieldKey === "consent");
    expect(stored).toHaveLength(1);
    const consent = openHealthField("imported-1", "consent", stored[0]!.sealedValue) as Record<string, unknown>;
    expect(consent.version).toBe("pathfinder-health-record-2026");
    expect(consent).not.toHaveProperty("importedFromOnlineForm");
    expect(state.records[0]!.importedAt).toBeNull();
  });

  it("is not marked for a record that was never imported", async () => {
    state.records = [];
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    expect((await viewHealthRecord(leader, "club-a", "member-1", now)).importedForReview).toBe(false);
  });
});

describe("refused requests are audited", () => {
  const registrar: HealthViewer = { kind: "CLUB_REGISTRAR", organizationId: "club-a", accountId: "acct-2" };

  beforeEach(async () => {
    resetState();
    await saveHealthRecord(leader, "club-a", "member-1", syntheticRecord, now);
    state.audit = [];
  });

  function expectNoHealthValues() {
    for (const marker of healthMarkers) expect(JSON.stringify(state.audit)).not.toContain(marker);
  }

  it("records each request by another club's director, with ids only", async () => {
    const cases: Array<[() => Promise<unknown>, string, string]> = [
      [() => viewHealthRecord(otherLeader, "club-a", "member-1", now), "HEALTH_RECORD_ACCESS_REFUSED", "VIEW_RECORD"],
      [() => saveHealthRecord(otherLeader, "club-a", "member-1", syntheticRecord, now), "HEALTH_RECORD_SAVE_REFUSED", "SAVE_RECORD"],
      [() => confirmHealthRecord(otherLeader, "club-a", "member-1", now), "HEALTH_RECORD_SAVE_REFUSED", "CONFIRM_RECORD"],
      [() => healthSummariesForMembers(otherLeader, "club-a", ["member-1"], now), "HEALTH_RECORD_ACCESS_REFUSED", "VIEW_SUMMARIES"],
      [() => createHealthRecordLink(otherLeader, { organizationId: "club-a", rosterMemberId: "member-1", recipientEmail: "p@example.test" }, now), "HEALTH_RECORD_ACCESS_REFUSED", "SEND_LINK"],
      [() => listHealthRecordLinks(otherLeader, "club-a", "member-1", now), "HEALTH_RECORD_ACCESS_REFUSED", "LIST_LINKS"],
      [() => revokeHealthRecordLink(otherLeader, "club-a", "link-1", now), "HEALTH_RECORD_ACCESS_REFUSED", "REVOKE_LINK"],
    ];
    for (const [attempt, action, attempted] of cases) {
      state.audit = [];
      await expect(attempt()).rejects.toBeInstanceOf(HealthRecordError);
      expect(state.audit).toHaveLength(1);
      expect(state.audit[0]).toMatchObject({ action, metadata: { viewerKind: "CLUB_LEADER", actorAttendeeAccountId: "acct-9", organizationId: "club-a", attempted, reason: "OTHER_CLUB" } });
      expectNoHealthValues();
    }
  });

  it("records a view-only viewer's attempt to change a record", async () => {
    await expect(saveHealthRecord(admin, "club-a", "member-1", syntheticRecord, now)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(state.audit).toEqual([expect.objectContaining({ actorUserId: "admin-1", action: "HEALTH_RECORD_SAVE_REFUSED", entityId: "member-1" })]);
    expectNoHealthValues();
  });

  it("records a member who is not on the club's roster", async () => {
    await expect(viewHealthRecord(leader, "club-a", "member-9", now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    await expect(confirmHealthRecord(leader, "club-a", "member-9", now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    await expect(viewHealthEntryStatus(registrar, "club-a", "member-9", now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    await expect(listHealthRecordLinks(leader, "club-a", "member-9", now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect(state.audit.map((entry) => (entry.metadata as { reason: string }).reason)).toEqual(Array(4).fill("MEMBER_NOT_IN_CLUB"));
    expectNoHealthValues();
  });

  it("records an event-scoped request outside the viewer's events, with the event in the metadata only", async () => {
    await expect(viewHealthRecord(staff, "club-a", "member-1", now, { eventId: "event-2" })).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    await expect(viewHealthRecord(coordinator, "club-a", "member-1", new Date("2026-11-11T12:00:00Z"), { eventId: "event-1" })).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect(state.audit).toHaveLength(2);
    expect(state.audit[0]).toMatchObject({ actorUserId: "staff-1", metadata: { eventId: "event-2", reason: "OUTSIDE_EVENT_SCOPE" } });
    expect(state.audit[1]).toMatchObject({ metadata: { actorAttendeeAccountId: "acct-coord", eventId: "event-1", reason: "OUTSIDE_EVENT_SCOPE" } });
    expect(state.audit[0]).not.toHaveProperty("eventId");
    expectNoHealthValues();
  });

  it("never stores caller-supplied text as an id", async () => {
    await expect(viewHealthRecord(leader, "club-a", "not an id <x>", now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect(state.audit[0]).toMatchObject({ entityId: "invalid", metadata: { rosterMemberId: "invalid" } });
  });

  it("writes nothing for a private link that does not work, which has no one to name", async () => {
    await expect(resolveHealthLinkForFill(TOKEN, now)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    await expect(submitHealthRecordViaLink(TOKEN, syntheticRecord, now)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    expect(state.audit).toHaveLength(0);
  });
});
