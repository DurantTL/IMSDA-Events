import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #2190: block designs for the automatic Monthly Record reminder. An in-memory stand-in for the database; the clubs,
 * people and addresses are made up.
 */
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  designs: new Map<string, Record<string, unknown>>(),
  outbox: [] as Record<string, unknown>[],
  audit: [] as Record<string, unknown>[],
  delivered: [] as string[][],
  clock: 1_000,
  user: { id: "staff-1", globalRole: "STAFF", email: "clubs.admin@example.test", displayName: "Casey Admin" } as { id: string; globalRole: string; email: string; displayName: string } | null,
  clubsAdmin: true,
  failRead: false,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.example.test" }) }));
vi.mock("@/lib/prisma", () => {
  const client = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(client),
    automaticEmailDesign: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        if (state.failRead) throw new Error("synthetic read failure");
        return state.designs.get(where.key) ?? null;
      },
      findMany: async () => [...state.designs.values()],
      createMany: async ({ data }: { data: Row[] }) => {
        if (state.designs.has(data[0]!.key as string)) return { count: 0 };
        state.designs.set(data[0]!.key as string, { publishedDocument: null, publishedSubject: null, publishedAt: null, updatedAt: new Date(state.clock++), ...data[0] });
        return { count: 1 };
      },
      updateMany: async ({ where, data }: { where: { key: string; updatedAt: Date }; data: Row }) => {
        const row = state.designs.get(where.key);
        if (!row || (row.updatedAt as Date).getTime() !== where.updatedAt.getTime()) return { count: 0 };
        Object.assign(row, { updatedAt: new Date(state.clock++) }, data);
        return { count: 1 };
      },
      update: async ({ where, data }: { where: { key: string }; data: Row }) => { Object.assign(state.designs.get(where.key)!, data); },
    },
    messageOutbox: {
      count: async () => state.outbox.length,
      create: async ({ data }: { data: Row }) => { const row = { id: `message-${state.outbox.length + 1}`, ...data }; state.outbox.push(row); return { id: row.id }; },
    },
  };
  return { getPrisma: () => client };
});
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (entry: Row) => { state.audit.push(entry); } }));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: async (options: { messageIds: string[] }) => { state.delivered.push(options.messageIds); return { sentIds: options.messageIds, rescheduledIds: [] }; } }));
vi.mock("@/modules/communications/account-email", () => ({
  AccountEmailNotConfiguredError: class extends Error {},
  isAccountEmailConfigured: () => true,
  getAccountEmailSender: () => ({ name: "IMAdventist", address: "events@example.test", replyTo: null }),
}));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({}) }));
vi.mock("@/modules/communications/email-layout-settings", async () => {
  const { DEFAULT_EMAIL_LAYOUT_SETTINGS } = await import("@/modules/communications/email-layout-domain");
  return { loadEmailLayoutSettings: async () => DEFAULT_EMAIL_LAYOUT_SETTINGS };
});
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => ({ user: state.user }) }));
vi.mock("@/modules/access/admin-roles", () => ({ isActiveClubsAdministrator: async () => state.clubsAdmin, isActiveYouthAdministrator: async () => true }));

import { PUT as save } from "@/app/api/admin/club-reports/reminder-designs/[kind]/route";
import { POST as publishRoute, DELETE as builtInRoute } from "@/app/api/admin/club-reports/reminder-designs/[kind]/publish/route";
import { POST as testRoute } from "@/app/api/admin/club-reports/reminder-designs/[kind]/test-send/route";
import { POST as previewRoute } from "@/app/api/admin/club-reports/reminder-designs/preview/route";
import {
  checkReminderDesign,
  renderReminderDesign,
  reminderDesignValues,
  starterReminderDesign,
  type ReminderDesignContent,
} from "@/modules/club-reports/monthly-reminder-design-domain";
import { UNSAVED_DESIGN_VERSION, getReminderDesign, loadPublishedReminderDesign } from "@/modules/club-reports/monthly-reminder-design";

const values = reminderDesignValues({
  directorName: "Pat <b>[x](https://evil.example)</b> **Person**",
  clubName: "Aspen_Pathfinders & {{record_link}} zzmarkduezz",
  reportMonth: "2026-10",
  recordsUrl: "https://events.example.test/account/clubs/club-a/records",
});

const origin = "http://localhost:3000";
const request = (path: string, method: string, body?: unknown, from = origin) => new Request(`${origin}${path}`, {
  method,
  headers: { Origin: from, "Content-Type": "application/json", Host: "localhost:3000" },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const params = (kind: string) => ({ params: Promise.resolve({ kind }) });
const body = (design: ReminderDesignContent, baseUpdatedAt: string) => ({ title: "Reminder", ...design, baseUpdatedAt });
const withBlocks = (blocks: unknown[], subject = "{{club_name}}: {{month}}"): ReminderDesignContent => ({ subject, preheader: "", document: { schemaVersion: 1, blocks } as ReminderDesignContent["document"] });
const linkButton = { id: "b", type: "button", label: "Open", url: "{{record_link}}" };
const context = { resolveImageUrl: () => null, subject: "" };
const errorsOf = (design: ReminderDesignContent) => checkReminderDesign(design, context).filter((issue) => issue.level === "error").map((issue) => issue.message);

beforeEach(() => {
  state.designs.clear();
  Object.assign(state, { outbox: [], audit: [], delivered: [], clubsAdmin: true, failRead: false, user: { id: "staff-1", globalRole: "STAFF", email: "clubs.admin@example.test", displayName: "Casey Admin" } });
});

describe("filling a design", () => {
  it("fills every placeholder, and a name can never become a link, formatting or markup", () => {
    const rendered = renderReminderDesign(withBlocks([
      { id: "a", type: "message", markdown: "Hello {{director_name}}, {{ club_name }} is due {{due_date}}." },
      linkButton,
      { id: "f", type: "footer", text: "From {{club_name}}" },
    ]), values)!;
    expect(rendered.bodyHtml).toContain('href="https://events.example.test/account/clubs/club-a/records"');
    expect(rendered.bodyHtml).not.toContain("<b>");
    expect(rendered.bodyHtml).not.toContain('href="https://evil.example');
    expect(rendered.bodyHtml).not.toContain("<strong>Person");
    expect(rendered.bodyHtml).toContain("is due November 10.");
    // A value is written once: a placeholder or marker typed inside a club name stays as typed.
    expect(rendered.bodyText).toContain("Aspen_Pathfinders & {{record_link}} zzmarkduezz");
    expect(rendered.bodyText).toContain("Open: https://events.example.test/account/clubs/club-a/records");
    expect(rendered.subject).toBe("Aspen_Pathfinders & {{record_link}} zzmarkduezz: October 2026");
  });

  it("greets an account with no name", () => {
    expect(reminderDesignValues({ directorName: " ", clubName: "A", reportMonth: "2026-10", recordsUrl: "https://x.example" }).director_name).toBe("club leader");
  });

  it("starts from a design that passes its own check for both reminders", () => {
    for (const slug of ["early", "overdue"] as const) {
      expect(errorsOf(starterReminderDesign(slug))).toEqual([]);
      expect(renderReminderDesign(starterReminderDesign(slug), values)).not.toBeNull();
    }
  });

  it("accepts a text link to the record, and refuses a design with no link or with a placeholder it cannot fill", () => {
    expect(errorsOf(withBlocks([{ id: "a", type: "message", markdown: "[Open it]({{record_link}})" }]))).toEqual([]);
    const noLink = withBlocks([{ id: "a", type: "message", markdown: "Please file. {{record_link}}" }]);
    expect(errorsOf(noLink).join(" ")).toContain("must link to the Monthly Record");
    expect(renderReminderDesign(noLink, values)).toBeNull();
    expect(errorsOf(withBlocks([linkButton], "{{child_name}} and {{month")).join(" ")).toMatch(/\{\{child_name\}\}[\s\S]*\{\{month/);
  });
});

describe("saving, publishing and going back", () => {
  it("uses the built-in wording until a design is published, and again after going back", async () => {
    expect(await loadPublishedReminderDesign("early")).toBeNull();
    const starter = starterReminderDesign("early");
    const saved = await (await save(request("/api/x", "PUT", body(starter, UNSAVED_DESIGN_VERSION)), params("early"))).json() as { updatedAt: string };
    expect(await loadPublishedReminderDesign("early")).toBeNull();
    expect((await publishRoute(request("/api/x", "POST", { baseUpdatedAt: saved.updatedAt }), params("early"))).status).toBe(200);
    expect((await loadPublishedReminderDesign("early"))?.subject).toBe(starter.subject);
    expect(await loadPublishedReminderDesign("overdue")).toBeNull();
    // Publishing keeps the version, so the person can go on editing.
    expect((await getReminderDesign("early")).updatedAt).toBe(saved.updatedAt);
    expect((await builtInRoute(request("/api/x", "DELETE"), params("early"))).status).toBe(200);
    expect(await loadPublishedReminderDesign("early")).toBeNull();
    expect((await getReminderDesign("early")).updatedAt).toBe(saved.updatedAt);
    expect(state.audit.map((entry) => entry.action)).toEqual(["AUTOMATIC_EMAIL_DESIGN_SAVED", "AUTOMATIC_EMAIL_DESIGN_PUBLISHED", "AUTOMATIC_EMAIL_DESIGN_REMOVED"]);
    // Nothing was queued or sent.
    expect(state.outbox).toHaveLength(0);
  });

  it("keeps the published design while a newer one is only saved, and refuses to publish one with no record link", async () => {
    await publishRoute(request("/api/x", "POST", { baseUpdatedAt: UNSAVED_DESIGN_VERSION }), params("early"));
    const base = (await getReminderDesign("early")).updatedAt;
    const broken = withBlocks([{ id: "a", type: "message", markdown: "No link here." }]);
    const saved = await (await save(request("/api/x", "PUT", body(broken, base)), params("early"))).json() as { updatedAt: string };
    const refused = await publishRoute(request("/api/x", "POST", { baseUpdatedAt: saved.updatedAt }), params("early"));
    expect(refused.status).toBe(422);
    expect((await loadPublishedReminderDesign("early"))?.subject).toBe(starterReminderDesign("early").subject);
  });

  it("lets the starting design be published without saving, then edited", async () => {
    expect((await publishRoute(request("/api/x", "POST", { baseUpdatedAt: UNSAVED_DESIGN_VERSION }), params("early"))).status).toBe(200);
    expect((await publishRoute(request("/api/x", "POST", { baseUpdatedAt: UNSAVED_DESIGN_VERSION }), params("early"))).status).toBe(200);
    expect((await save(request("/api/x", "PUT", body(starterReminderDesign("early"), UNSAVED_DESIGN_VERSION)), params("early"))).status).toBe(200);
    expect((await save(request("/api/x", "PUT", body(starterReminderDesign("early"), UNSAVED_DESIGN_VERSION)), params("early"))).status).toBe(409);
  });

  it("refuses an out-of-date save or publish", async () => {
    await save(request("/api/x", "PUT", body(starterReminderDesign("early"), UNSAVED_DESIGN_VERSION)), params("early"));
    expect((await save(request("/api/x", "PUT", body(starterReminderDesign("early"), UNSAVED_DESIGN_VERSION)), params("early"))).status).toBe(409);
    expect((await publishRoute(request("/api/x", "POST", { baseUpdatedAt: UNSAVED_DESIGN_VERSION }), params("early"))).status).toBe(409);
  });

  it("falls back to the built-in wording when a design cannot be read", async () => {
    state.failRead = true;
    expect(await loadPublishedReminderDesign("early")).toBeNull();
    state.failRead = false;
    state.designs.set("MONTHLY_RECORD_REMINDER_EARLY", { key: "MONTHLY_RECORD_REMINDER_EARLY", publishedSubject: "S", publishedDocument: { schemaVersion: 99 } });
    expect(await loadPublishedReminderDesign("early")).toBeNull();
  });

  it("sends a test only to the signed-in person, filled with made-up values", async () => {
    const response = await testRoute(request("/api/x", "POST", { to: "someone.else@example.test" }), params("overdue"));
    expect(response.status).toBe(202);
    expect(state.outbox).toHaveLength(1);
    expect(state.outbox[0]).toMatchObject({ recipientEmail: "clubs.admin@example.test", recipientKind: "TEST", templateKey: "BLOCK_EMAIL_TEST" });
    expect(String(state.outbox[0]!.subjectSnapshot)).toBe("[Test] Sample Pathfinder Club: October 2026 Monthly Record is not submitted");
  });

  it("previews with the reminder's own why-you-got-this line and no unsubscribe link", async () => {
    const response = await previewRoute(request("/api/x", "POST", starterReminderDesign("early")));
    const preview = await response.json() as { html: string; text: string; hasErrors: boolean };
    expect(preview.hasErrors).toBe(false);
    expect(preview.text).toContain("Hello Jordan Sample,");
    expect(preview.text).toContain("whose Monthly Record for last month is not submitted yet");
    expect(preview.html).not.toContain("Unsubscribe");
  });

  it("lets only a Clubs Administrator or system administrator, from this site, do any of it", async () => {
    const calls = (from?: string) => [
      save(request("/api/x", "PUT", body(starterReminderDesign("early"), UNSAVED_DESIGN_VERSION), from), params("early")),
      publishRoute(request("/api/x", "POST", { baseUpdatedAt: UNSAVED_DESIGN_VERSION }, from), params("early")),
      builtInRoute(request("/api/x", "DELETE", undefined, from), params("early")),
      testRoute(request("/api/x", "POST", undefined, from), params("early")),
      previewRoute(request("/api/x", "POST", starterReminderDesign("early"), from)),
    ];
    for (const response of await Promise.all(calls("https://elsewhere.example"))) expect(response.status).toBe(403);
    state.clubsAdmin = false;
    for (const response of await Promise.all(calls())) expect(response.status).toBe(403);
    state.user = null;
    for (const response of await Promise.all(calls())) expect(response.status).toBe(401);
    expect(state.designs.size).toBe(0);
    expect(state.outbox).toHaveLength(0);
  });
});
