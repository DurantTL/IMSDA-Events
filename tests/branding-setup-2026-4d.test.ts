import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: vi.fn() }));

import {
  BRANDING_SETUP_FIELDS,
  applyBrandingSetup,
  brandingSetupUsage,
  planBrandingSetup,
  type BrandingSetupClient,
  type BrandingSetupPlan,
} from "@/modules/system-admin/branding-setup";
import { resolveBranding } from "@/modules/system-admin/branding-domain";

/**
 * The new-conference setup step (#2026, part 4d). Synthetic names only. The row below is what the older migrations write
 * to the one Platform settings row of a new database: the setup must replace or clear every one of them.
 */
const MIGRATION_ROW = {
  organizationName: "IMSDA Events", shortName: "IMSDA", productName: "IMAdventist", productDescriptor: "Events & Club Ministry",
  conferenceAbbreviation: null, regionLine: "Iowa and Missouri", youthOfficeMailingAddress: null, logoUrl: null, publicWebsiteUrl: null,
  clubHelpEmail: "youth@imsda.org", publicHelpEmail: null, emailHelpEmail: "support@imsda.org", publicHelpPhone: null,
  emailHelpPhone: "(515) 223-1197", defaultSenderName: "IMSDA Events", emailHeaderName: "IMSDA Events", emailClubHeaderName: "IMSDA Events",
  passkeyRpId: null,
};

const EXAMPLE = {
  organizationName: "Example Conference of Churches", shortName: "Example Conference", productName: "Example Events",
  conferenceAbbreviation: "EX-CO", regionLine: "North and South", youthOfficeMailingAddress: "Youth Office, 1 Example Road, Testville, ZZ 00000",
  publicWebsiteUrl: "https://example.org", clubHelpEmail: " Youth@Example.org ", helpEmail: "help@example.org", helpPhone: "515 555 0100",
  senderName: "Example Events Team", passkeyDomain: "Events.Example.org",
};

function ok(values: Parameters<typeof planBrandingSetup>[0]) {
  const plan = planBrandingSetup(values);
  if (!plan.ok) throw new Error(plan.errors.join("; "));
  return plan;
}

function fakeClient(counts: { registrations?: number; users?: number; accounts?: number; templates?: number } = {}, row: Record<string, string | null> | null = { ...MIGRATION_ROW }) {
  const writes: Array<{ create: Record<string, unknown>; update: Record<string, unknown> }> = [];
  const audits: Array<Record<string, unknown>> = [];
  const client: BrandingSetupClient = {
    registration: { count: async () => counts.registrations ?? 0 },
    user: { count: async () => counts.users ?? 0 },
    attendeeAccount: { count: async () => counts.accounts ?? 0 },
    clubFormTemplate: { count: async () => counts.templates ?? 0 },
    seededFormTemplate: { count: async () => 0 },
    platformSettings: {
      findUnique: async () => row,
      upsert: async (args) => { writes.push({ create: args.create, update: args.update }); return {}; },
    },
    auditLog: { create: async (args) => { audits.push(args.data as unknown as Record<string, unknown>); return {}; } },
    $transaction: async (callback) => callback(client),
  };
  return { client, writes, audits };
}

describe("branding setup values (#2026 4d)", () => {
  it("needs an organization name and says so in words", () => {
    expect(planBrandingSetup({})).toEqual({ ok: false, errors: ["The organization name is required (--organization-name)."] });
    expect(planBrandingSetup({ organizationName: "  " }).ok).toBe(false);
  });

  it("stores each value cleaned the way the Platform settings page does", () => {
    const plan = ok(EXAMPLE);
    expect(plan.columns).toMatchObject({
      organizationName: "Example Conference of Churches", shortName: "Example Conference", productName: "Example Events",
      conferenceAbbreviation: "EX-CO", regionLine: "North and South", publicWebsiteUrl: "https://example.org",
      clubHelpEmail: "youth@example.org", publicHelpEmail: "help@example.org", emailHelpEmail: "help@example.org",
      publicHelpPhone: "(515) 555-0100", emailHelpPhone: "(515) 555-0100", defaultSenderName: "Example Events Team",
      productDescriptor: null, logoUrl: null, passkeyRpId: "events.example.org",
    });
  });

  it("clears every value not given and defaults the sender and header names", () => {
    const plan = ok({ organizationName: "Example Conference of Churches" });
    expect(plan.columns).toEqual({
      organizationName: "Example Conference of Churches", shortName: null, productName: null, productDescriptor: null, conferenceAbbreviation: null,
      regionLine: null, youthOfficeMailingAddress: null, logoUrl: null, publicWebsiteUrl: null, clubHelpEmail: null, publicHelpEmail: null,
      emailHelpEmail: null, publicHelpPhone: null, emailHelpPhone: null, defaultSenderName: "Example Conference of Churches",
      emailHeaderName: "Example Conference of Churches", emailClubHeaderName: "Example Conference of Churches", passkeyRpId: null,
    });
    const named = ok({ organizationName: "Example Conference of Churches", productName: "Example Events", emailHeaderName: "Example Header", clubEmailHeaderName: "Example Clubs" });
    expect(named.columns).toMatchObject({ defaultSenderName: "Example Events", emailHeaderName: "Example Header", emailClubHeaderName: "Example Clubs" });
  });

  it("refuses what the Platform settings page refuses, with the field named", () => {
    const bad = planBrandingSetup({
      organizationName: "Example Conference of Churches", shortName: "S".repeat(41), conferenceAbbreviation: "A".repeat(13), clubHelpEmail: "not an email",
      helpPhone: "call me", publicWebsiteUrl: "javascript:alert(1)", passkeyDomain: "https://events.example.org/x", logoUrl: "ftp://example.org/logo.png",
      emailHeaderName: "H".repeat(41),
    });
    expect(bad.ok).toBe(false);
    const text = bad.ok ? "" : bad.errors.join("\n");
    for (const label of ["Short name", "Conference abbreviation", "Club help email", "General help phone", "Public website", "Passkey domain", "Logo address", "Email header name"]) {
      expect(text, label).toContain(label);
    }
    expect(text).not.toMatch(/undefined|Invalid input/);
  });

  it("derives a long sender name only if it fits, and refuses one that does not", () => {
    expect(planBrandingSetup({ organizationName: "O".repeat(60) }).ok).toBe(false);
    expect(ok({ organizationName: "O".repeat(60), senderName: "Example Events" }).columns.emailHeaderName).toBe("Example Events");
  });

  it("lists every flag in the usage text and names no conference", () => {
    const usage = brandingSetupUsage();
    for (const field of BRANDING_SETUP_FIELDS) expect(usage).toContain(`--${field.flag}`);
    expect(usage).not.toMatch(/IMSDA|Iowa|Missouri|imsda\.org/i);
    expect(new Set(BRANDING_SETUP_FIELDS.map((field) => field.flag)).size).toBe(BRANDING_SETUP_FIELDS.length);
  });
});

describe("applying the setup", () => {
  it("replaces or clears every value an older migration wrote, and says what changed", async () => {
    const { client, writes } = fakeClient();
    const result = await applyBrandingSetup(client, ok({ organizationName: "Example Conference of Churches", shortName: "Example Conference" }));
    expect(result.status).toBe("applied");
    expect(writes).toHaveLength(1);
    const stored = JSON.stringify(writes[0]!.update);
    expect(stored).not.toMatch(/IMSDA|imsda|IMAdventist|Iowa|Missouri|223-1197/);
    expect(writes[0]!.update).toMatchObject({ regionLine: null, clubHelpEmail: null, emailHelpEmail: null, emailHelpPhone: null, productName: null, productDescriptor: null });
    expect(writes[0]!.create).toMatchObject({ id: "platform", organizationName: "Example Conference of Churches" });
    if (result.status !== "applied") throw new Error("expected applied");
    const changed = Object.fromEntries(result.changes.map((change) => [change.field, change]));
    expect(changed.shortName).toEqual({ field: "shortName", before: "IMSDA", after: "Example Conference" });
    expect(changed.emailHelpEmail).toEqual({ field: "emailHelpEmail", before: "support@imsda.org", after: null });
    expect(result.unchanged).toContain("logoUrl");
    // The result is what the site now shows: blank names fall back to the organization, never to the old one.
    expect(resolveBranding(writes[0]!.update).productName).toBe("Example Conference of Churches");
  });

  it("writes nothing on a dry run", async () => {
    const { client, writes } = fakeClient();
    const result = await applyBrandingSetup(client, ok(EXAMPLE), { dryRun: true });
    expect(result.status).toBe("dry-run");
    expect(writes).toEqual([]);
    expect(result.status === "dry-run" && result.changes.length).toBeGreaterThan(5);
  });

  it("is safe to run again: a second run changes nothing", async () => {
    const plan = ok(EXAMPLE);
    const first = fakeClient();
    await applyBrandingSetup(first.client, plan);
    const second = fakeClient({}, first.writes[0]!.update as Record<string, string | null>);
    const result = await applyBrandingSetup(second.client, plan);
    expect(result.status === "applied" && result.changes).toEqual([]);
  });

  it.each([[{ registrations: 1 }], [{ users: 1 }], [{ accounts: 1 }]])("refuses a database that has registrations or accounts (%j), and writes nothing", async (counts) => {
    const { client, writes } = fakeClient(counts);
    const result = await applyBrandingSetup(client, ok(EXAMPLE));
    expect(result.status).toBe("refused");
    expect(writes).toEqual([]);
  });

  it("runs on such a database with force, and says so", async () => {
    const { client, writes } = fakeClient({ registrations: 3, users: 2 });
    const result = await applyBrandingSetup(client, ok(EXAMPLE), { force: true });
    expect(result.status).toBe("applied");
    expect(result.status === "applied" && result.forced).toBe(true);
    expect(writes).toHaveLength(1);
  });

  it("writes an audit entry for a forced run only, with the actor and both sides of each changed field", async () => {
    const forced = fakeClient({ registrations: 3 });
    await applyBrandingSetup(forced.client, ok(EXAMPLE), { force: true });
    expect(forced.audits).toHaveLength(1);
    const entry = forced.audits[0] as { action: string; metadata: { actor: string; forced: boolean; before: Record<string, string | null>; after: Record<string, string | null> } };
    expect(entry.action).toBe("PLATFORM_SETTINGS_UPDATED");
    expect(entry.metadata.actor).toBe("branding setup script");
    expect(entry.metadata.before.shortName).toBe("IMSDA");
    expect(entry.metadata.after.shortName).toBe("Example Conference");
    expect(Object.keys(entry.metadata.before)).toEqual(Object.keys(entry.metadata.after));
    expect(entry.metadata.before).not.toHaveProperty("logoUrl");
    const plain = fakeClient();
    await applyBrandingSetup(plain.client, ok(EXAMPLE));
    expect(plain.audits).toEqual([]);
    const dry = fakeClient({ registrations: 3 });
    await applyBrandingSetup(dry.client, ok(EXAMPLE), { force: true, dryRun: true });
    expect(dry.audits).toEqual([]);
  });

  it("writes the settings and the audit entry in one transaction, and neither when the audit write fails", async () => {
    const forced = fakeClient({ registrations: 3 });
    let inside = 0;
    const real = forced.client.$transaction;
    forced.client.$transaction = async (callback) => { inside += 1; return real(callback); };
    await applyBrandingSetup(forced.client, ok(EXAMPLE), { force: true });
    expect(inside).toBe(1);
    expect(forced.writes).toHaveLength(1);
    expect(forced.audits).toHaveLength(1);
    // A failing audit write rolls the whole transaction back: the fake keeps writes only when the callback finishes.
    const failing = fakeClient({ registrations: 3 });
    failing.client.$transaction = async (callback) => {
      const before = failing.writes.length;
      try { return await callback({ ...failing.client, auditLog: { create: async () => { throw new Error("audit failed"); } } }); }
      catch (error) { failing.writes.length = before; throw error; }
    };
    await expect(applyBrandingSetup(failing.client, ok(EXAMPLE), { force: true })).rejects.toThrow("audit failed");
    expect(failing.writes).toEqual([]);
  });

  it("never clears a passkey domain it was not given, and sets one it was", async () => {
    const stored = { ...MIGRATION_ROW, passkeyRpId: "events.example.org" };
    const kept = fakeClient({}, stored);
    await applyBrandingSetup(kept.client, ok({ organizationName: "Example Conference of Churches" }));
    expect(kept.writes[0]!.update).not.toHaveProperty("passkeyRpId");
    const set = fakeClient();
    await applyBrandingSetup(set.client, ok({ organizationName: "Example Conference of Churches", passkeyDomain: "events.example.org" }));
    expect(set.writes[0]!.update).toMatchObject({ passkeyRpId: "events.example.org" });
  });

  it("counts built-in form templates already stored, which keep the names they were created with", async () => {
    const { client } = fakeClient({ templates: 10 });
    const result = await applyBrandingSetup(client, ok(EXAMPLE));
    expect(result.status === "applied" && result.existingTemplates).toBe(10);
  });

  it("creates the row when a database has none", async () => {
    const { client, writes } = fakeClient({}, null);
    const result = await applyBrandingSetup(client, ok({ organizationName: "Example Conference of Churches" }));
    expect(result.status).toBe("applied");
    expect(writes[0]!.create.id).toBe("platform");
  });
});

describe("the plan type", () => {
  it("is an ok plan or a list of errors", () => {
    const plan: BrandingSetupPlan = planBrandingSetup({ organizationName: "Example Conference of Churches" });
    expect(plan.ok).toBe(true);
  });
});
