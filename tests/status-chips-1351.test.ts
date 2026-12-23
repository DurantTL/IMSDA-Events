import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { masterAwardStatusTone } from "@/modules/earned-awards/domain";
import { staffRecordKindTone } from "@/modules/club-reports/staff-monthly-records-domain";

const read = (path: string) => readFileSync(path, "utf8");

describe("status chips and badges use the shared classes (#1351)", () => {
  it("maps record and rule states to the approved tones", () => {
    expect(staffRecordKindTone).toEqual({ MISSING: "coral", DRAFT: "gold", DUE: "gold", TO_REVIEW: "purple", REVIEWED: "green", NOT_YET_DUE: "neutral", ADVENTURER: "neutral" });
    expect(masterAwardStatusTone).toEqual({ DRAFT: "gold", ACTIVE: "green", INACTIVE: "neutral" });
  });

  it("defines the chip colors from tokens, not hex", () => {
    const css = read("app/globals.css");
    expect(css).toMatch(/--coral-soft: #fff1ef;/);
    expect(css).toMatch(/--gold-text: #805807;/);
    expect(css).toMatch(/\.status-chip\.gold \{[^}]*var\(--gold-text\)/);
    expect(css).toMatch(/\.status-chip\.coral \{[^}]*var\(--coral-soft\)/);
  });

  it("no longer keeps one-off chip copies in the module CSS", () => {
    expect(read("components/people-directory.module.css")).not.toMatch(/^\.(chip|kind|green|gold|coral|badge) /m);
    expect(read("components/staff-monthly-records.module.css")).not.toMatch(/^\.(badge|late)[ [{]/m);
    expect(read("components/master-award-rules.module.css")).not.toMatch(/^\.(badge|DRAFT|ACTIVE|INACTIVE|check_flag) /m);
    expect(read("components/site-content-workspace.module.css")).not.toMatch(/^\.(chip|chipWarn|chipGood) /m);
  });

  it("renders the shared classes in the components", () => {
    expect(read("components/people-directory.tsx")).toContain('className="count-badge"');
    expect(read("components/people-directory.tsx")).toContain("`status-chip ${chip.tone}`");
    expect(read("components/staff-monthly-records.tsx")).toContain('<span className="status-chip coral">Late</span>');
    expect(read("components/site-content-workspace.tsx")).toContain('"status-chip green"');
    expect(read("components/master-award-rules-workspace.tsx")).toContain("Manual check");
  });
});

describe("a record waiting for approval says the approved word (B12, #1506)", () => {
  it("shows a scheduled email waiting to be approved as Pending approval", async () => {
    const { SCHEDULED_EMAIL_STATUS_LABELS } = await import("@/modules/communications/scheduled-email-options");
    expect(SCHEDULED_EMAIL_STATUS_LABELS.SCHEDULED).toBe("Pending approval");
    expect(Object.values(SCHEDULED_EMAIL_STATUS_LABELS)).not.toContain("Waiting for approval");
  });

  it("keeps the registration card's status and the portal counts on the shared chip and badge", () => {
    expect(read("components/account-registration-card.tsx")).toContain("status-chip ${REGISTRATION_STATUS_CHIP_TONE");
    expect(read("app/(public)/account/(portal)/registrations/page.tsx")).toContain('<span className="count-badge">({counts[key]})</span>');
  });
});

describe("staff pages moved to the shared chip and count badge (L4, #2025)", () => {
  it("no longer keeps their own chip looks", () => {
    expect(read("components/system-readiness-workspace.tsx")).toContain("`status-chip ${statusTone[row.status]}`");
    expect(read("components/system-readiness-workspace.module.css")).not.toMatch(/^\.(badge|ok|attention|info|unknown) /m);
    expect(read("components/environment-status-panel.tsx")).toContain("status-chip ${statusTone[");
    expect(read("app/globals.css")).not.toMatch(/^\.(environment-status-badge|schedule-chip)/m);
    for (const file of ["components/honors-schedule-board.tsx", "components/honors-schedule-agenda.tsx"]) {
      expect(read(file), file).not.toContain("schedule-chip");
      expect(read(file), file).toContain("status-chip");
    }
  });

  it("shows the calendar and communications tab counts in the count badge", () => {
    expect(read("components/calendar-admin-workspace.tsx").match(/<span className="count-badge">/g)).toHaveLength(4);
    expect(read("components/communications-tabs.tsx")).toContain('<span className="count-badge">{deliveryCount}</span>');
    expect(read("components/communications-workspace.tsx")).toContain("deliveryCount={messaging ? Object.values(messaging.counts)");
    expect(read("app/globals.css")).not.toMatch(/\.communications-tabs button > span \{/);
  });

  it("records the two reviewed exceptions (L14) and teaches the L4 check to skip them", () => {
    expect(read("docs/SITE-RULES.md")).toMatch(/\| L14 \| Exceptions to L4/);
    expect(read("scripts/support/site-rule-checks.ts")).toContain("REVIEWED_OWN_CHIP = /(?:^|\\s)(?:badge-print[\\w-]*|badge-sheet[\\w-]*|badge-label[\\w-]*|badge-background-actions|[\\w-]*adminBadge[\\w-]*)(?:\\s|$)/");
    expect(read("app/(workspace)/admin/page.tsx")).toContain("styles.adminBadge");
    expect(read("app/(workspace)/check-in/badges/page.tsx")).toContain("badge-print-page");
  });
});
