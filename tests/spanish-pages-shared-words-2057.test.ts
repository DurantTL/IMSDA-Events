import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { uiLang, uiWord } from "@/lib/ui-words";
import { eventLine } from "@/modules/i18n/event-words";
import { sharedStatus } from "@/modules/i18n/status-words";
import { uiWordsFor } from "@/modules/i18n/ui-words";
import { en, type MessageKey } from "@/modules/i18n/messages/en";
import { es } from "@/modules/i18n/messages/es";
import { describePublicEventLifecycle } from "@/modules/events/public-domain";
import { registrationStatusWords } from "@/modules/registrations/status-words";

/**
 * The parts English-only pages also draw keep their English words and look them up in the `ui.*` lines (#2057). A word
 * with no line would silently stay English, so every literal they ask for must have one.
 */
const files = [
  "components/public-shirt-size-confirmation.tsx", "components/public-registration-files.tsx", "components/public-attendee-passes.tsx",
  "components/online-sessions-card.tsx", "components/public-session-signup.tsx", "components/public-group-choice.tsx", "components/registration-account-prompt.tsx",
  "components/public-header-links.tsx", "components/shared-top-bar.tsx", "components/account-shell-bar.tsx",
  "components/account-workspace-menu.tsx", "components/club-portal-nav.tsx", "components/club-portal-menu-dialog.tsx",
  "components/error-boundary-view.tsx", "components/event-when-where.tsx", "components/event-share-button.tsx",
  "components/public-event-landing-view.tsx", "app/(public)/events/[eventSlug]/loading.tsx",
  "app/(public)/events/[eventSlug]/not-found.tsx", "app/(public)/manage/[token]/loading.tsx",
];

/** Every string a file hands to `w(...)` or `<UiWord text=... />`, including both sides of a `? :`. */
function askedFor(file: string) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const literals = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node)) found.push(node.text);
    else if (ts.isConditionalExpression(node)) { literals(node.whenTrue); literals(node.whenFalse); }
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText() === "w" && node.arguments[0]) literals(node.arguments[0]);
    if (ts.isJsxAttribute(node) && node.name.getText() === "text" && node.initializer) {
      if (ts.isStringLiteral(node.initializer)) found.push(node.initializer.text);
      else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) literals(node.initializer.expression);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const words = uiWordsFor("es")!;

describe("shared screen words", () => {
  it.each(files)("%s asks only for words that have a line", (file) => {
    const asked = askedFor(file);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter((text) => !(text in words))).toEqual([]);
  });

  it("gives each English line one translation", () => {
    const seen = new Map<string, string>();
    for (const key of (Object.keys(en) as MessageKey[]).filter((candidate) => candidate.startsWith("ui."))) {
      expect(seen.get(en[key]) ?? es[key], en[key]).toBe(es[key]);
      seen.set(en[key], es[key]);
    }
  });

  it("shows English with no words and marks what stays English", () => {
    expect(uiWordsFor("en")).toBeNull();
    expect(uiWord(null, "Attendee {number}", { number: 2 })).toBe("Attendee 2");
    expect(uiWord(words, "Attendee {number}", { number: 2 })).toBe("Asistente 2");
    expect(uiLang(null, "Anything.")).toBeUndefined();
    expect(uiLang(words, "Anything.")).toBe("en");
    expect(uiLang(words, "Join")).toBeUndefined();
  });

  it("translates status and money labels, not the cancellation sentences", () => {
    for (const word of Object.values(registrationStatusWords)) expect(sharedStatus(words, word)).not.toBeNull();
    expect(sharedStatus(words, "Waitlisted · position 3")).toBe("En lista de espera · puesto 3");
    expect(sharedStatus(words, "$1,250.00 remaining")).toBe("Faltan $1,250.00");
    expect(sharedStatus(words, "No payment due on a cancelled registration")).toBeNull();
    expect(sharedStatus(null, "Anything")).toBe("Anything");
  });
});

describe("the event page's server lines", () => {
  const base = {
    audience: "PUBLIC", capacity: 40, waitlistEnabled: false, timezone: "America/Chicago", isPublished: true, archivedAt: null,
    startsAt: new Date("2027-06-04T12:00:00Z"), endsAt: new Date("2027-06-06T17:00:00Z"),
    registrationOpensOn: null as string | null, registrationClosesOn: null as string | null, lifecycleState: null,
  };
  const now = new Date("2027-01-10T12:00:00Z");
  const cases: Array<[string, Partial<typeof base>, number, boolean, Date?]> = [
    ["upcoming, far", { registrationOpensOn: "2027-03-01" }, 0, true],
    ["upcoming, next year", { registrationOpensOn: "2028-02-01", startsAt: new Date("2028-06-04T12:00:00Z"), endsAt: new Date("2028-06-06T17:00:00Z") }, 0, true],
    ["upcoming, days", { registrationOpensOn: "2027-01-20" }, 0, true],
    ["upcoming, tomorrow", { registrationOpensOn: "2027-01-11", audience: "CLUB" }, 0, true],
    ["ended", {}, 0, true, new Date("2027-07-01T12:00:00Z")],
    ["closed with a date", { registrationClosesOn: "2027-01-01" }, 0, true],
    ["waitlist", { waitlistEnabled: true }, 40, true],
    ["waitlist without a form", { waitlistEnabled: true }, 40, false],
    ["full", {}, 40, true],
    ["open without a form", {}, 0, false],
    ["open with one spot", { registrationClosesOn: "2027-05-01" }, 39, true],
    ["open without a capacity", { capacity: null as unknown as number }, 0, true],
  ];

  it.each(cases)("%s has a Spanish line for every part", (_name, change, occupied, formsListed, at) => {
    const lifecycle = describePublicEventLifecycle({ ...base, ...change } as Parameters<typeof describePublicEventLifecycle>[0], occupied, at ?? now, formsListed);
    for (const text of [lifecycle.statusLabel, lifecycle.detail, lifecycle.ctaLabel, lifecycle.formsHeading]) {
      expect(eventLine("es", words, text), text).not.toBeNull();
      expect(eventLine("es", words, text), text).not.toBe(text);
      expect(eventLine("en", null, text)).toBe(text);
    }
  });

  it("writes dates and counts in Spanish", () => {
    expect(eventLine("es", words, "Online registration is available through May 1, 2027. 1 spot currently remain."))
      .toBe("La inscripción en línea está disponible hasta el 1 de mayo de 2027. Queda 1 cupo.");
  });
});

describe("announcement labels", () => {
  it.each(["Urgent", "Important", "Update", "Featured notice", "Registration update", "Attendee update"])("%s has a Spanish line", (label) => {
    expect(words[label]).toBeTruthy();
  });
});
