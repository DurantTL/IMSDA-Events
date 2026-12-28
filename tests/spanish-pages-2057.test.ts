import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { isTranslatedPath, translatedPaths } from "@/modules/i18n/paths";
import { en, type MessageKey } from "@/modules/i18n/messages/en";
import { es } from "@/modules/i18n/messages/es";
import { formatDate, formatMessage, messageTemplate, translateServerText, translator } from "@/modules/i18n/translate";
import { HELP_NOTES, ACCOUNT_CARD_INTRO, SECURITY_NOTES } from "@/app/(public)/account/(portal)/overview-help";

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

/** Every file whose screen text must come from the message files. */
const translatedFiles = [
  "app/sign-in/page.tsx",
  "app/(public)/account/sign-up/page.tsx",
  "app/(public)/account/forgot-password/page.tsx",
  "app/(public)/account/verify-email/page.tsx",
  "app/(public)/account/sign-in/code/page.tsx",
  "app/(public)/account/(portal)/page.tsx",
  "components/login-form.tsx",
  "components/attendee-sign-up-form.tsx",
  "components/attendee-password-reset-form.tsx",
  "components/attendee-verify-by-address-form.tsx",
  "components/sign-in-code-form.tsx",
  "components/combined-passkey-sign-in-button.tsx",
  "app/(public)/account/(portal)/registrations/page.tsx",
  "app/(public)/account/(portal)/profile/page.tsx",
  "app/(public)/manage/[token]/page.tsx",
  "app/(public)/manage/[token]/not-found.tsx",
  "components/account-registration-card.tsx",
  "components/public-attendee-groups.tsx",
  "components/registration-action-disclosure.tsx",
  "components/attendee-registration-contact-form.tsx",
  "components/public-registration-contact-form.tsx",
  "components/profile-view.tsx",
  "components/verified-email-explainer.tsx",
  "components/attendee-account-settings.tsx",
  "components/attendee-profile-form.tsx",
  "app/(public)/events/[eventSlug]/page.tsx",
];

/**
 * English allowed to stay in a translated file: the youth (TLT) wording, shown only on the untranslated youth join
 * page (it describes parent approval, so it waits for approved wording), and the sample text of a developer-only box.
 */
const allowed: Record<string, string[]> = {
  // Payment, cancellation and refund wording stays English inside elements marked lang="en".
  "app/(public)/account/(portal)/registrations/page.tsx": [
    "This account reaches every registration whose contact email is your verified address, and nothing else. It is never matched on your name.",
    "Contact details can be updated with a fresh emailed code. Changes to attendance, rooms, activities, or transfers go through the event team. A cancellation is a request the event team reviews; sending one does not cancel or refund anything.",
  ],
  "app/(public)/manage/[token]/page.tsx": [
    "No payment is due online. The total is an estimate from the price of each person", "( each)",
    "Successful payments, net of refunds", "Refunds recorded",
    "Keep this link private", "Anyone with this link can view this registration", "and update its contact details", ", people, locations, and classes", ". It expires",
    "You have paid", "more than the total. Contact the event team.",
  ],
  // The metadata of an event that isn't published (never a page in another language).
  "app/(public)/events/[eventSlug]/page.tsx": ["Event registration unavailable", "This event registration page is not available."],
  "components/verified-email-explainer.tsx": [
    "Every registration whose contact email is this address appears under My registrations. Registrations are matched on the address, never on a name, so one made with a different address will not appear.",
    "It does not by itself give staff, club or admin access. Those need their own grant, or an invitation you accept.",
  ],
  // These name a field to the shared English check; a Spanish page passes its own message instead.
  "components/attendee-registration-contact-form.tsx": ["Email", "Phone"],
  "components/public-registration-contact-form.tsx": ["Email", "Phone"],
  "components/attendee-profile-form.tsx": ["Phone", "Emergency contact phone", "Dietary needs", "Accessibility needs",
    // Who sees an address or an emergency contact: privacy wording, left in English.
    "Only used to prefill address questions on your own registrations. Staff see an address only if you submit it on a registration. Clear every box to remove it.",
    "Someone we can reach if you need help at an event. Used only to prefill your registrations; you can change it on each form.",
  ],
  // The staff workspace view and the staff section stay English.
  "components/profile-view.tsx": [
    "Staff account", "Sign out of staff account", "Name", "Email", "Registration account", "Linked to",
    "Your name and email are managed by a system administrator, so they cannot be edited here.",
    "Your account", "Edit profile", "Your details, sign-in security and signed-in devices.",
    "Sign out of registration account", "Two-step sign-in is on.", "Signed in as", ". Saved details fill in new registration forms for you.",
  ],
  // Sign-in security (the signed-in devices panel and why directors need two steps) is not translated yet.
  "components/attendee-account-settings.tsx": [
    "Registration account", "Sign out everywhere else?", "Why club directors need this",
    "Club rosters hold young peoples birth dates. Once per sign-in youll confirm its you with your authenticator code or a passkey before your club opens.",
  ],
  "components/attendee-sign-up-form.tsx": [
    "Club code",
    "Parent or guardian email",
    "We email them a link. Your account works only after they approve it.",
    "Use your own email address. You will sign in with it.",
    "Enter your club code and your parent's email address.",
  ],
};

const textAttributes = new Set(["alt", "aria-label", "aria-description", "placeholder", "title", "label", "copyLabel", "eyebrow", "heading"]);
const textCalls = /^(setError|setStatus|setNotice|summaryMessage|require|emailBlockingMessage|passkeyPromptMessage)$/;
const words = (text: string) => /[A-Za-z]{2,}/.test(text);

/** Screen text written straight into the code: JSX text, text attributes, and strings handed to a message. */
function hardCodedText(file: string) {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const add = (text: string) => {
    const clean = text.replace(/\s+/g, " ").trim();
    if (words(clean) && !(allowed[file] ?? []).includes(clean)) found.push(clean);
  };
  /** Strings that become the value of `node`: not the arguments of calls such as t("key"). */
  const literals = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node)) add(node.text);
    else if (ts.isTemplateExpression(node)) add([node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" "));
    else if (ts.isConditionalExpression(node)) { literals(node.whenTrue); literals(node.whenFalse); }
    else if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) literals(node.right);
      else if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken || node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) literals(node.right);
    } else if (ts.isParenthesizedExpression(node)) literals(node.expression);
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) add(node.text.replace(/&[a-z]+;/g, ""));
    if (ts.isJsxAttribute(node) && node.initializer && textAttributes.has(node.name.getText())) {
      if (ts.isStringLiteral(node.initializer)) add(node.initializer.text);
      else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) literals(node.initializer.expression);
    }
    if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent)) literals(node.expression);
    if (ts.isCallExpression(node) && textCalls.test(node.expression.getText().split(".").pop() ?? "")) node.arguments.forEach(literals);
    if (ts.isNewExpression(node) && node.expression.getText() === "Error") node.arguments?.forEach(literals);
    if (ts.isPropertyAssignment(node) && ["title", "description", "email", "password"].includes(node.name.getText())) literals(node.initializer);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && node.left.getText().startsWith("found.")) literals(node.right);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)(?=[},])/g)].map((match) => match[1]).filter((name) => name !== "one" && name !== "other").sort();

describe("message files", () => {
  const keys = Object.keys(en) as MessageKey[];

  it("has a Spanish value for every English key, and no extra ones", () => {
    expect(Object.keys(es).sort()).toEqual([...keys].sort());
    for (const key of keys) expect(es[key].trim(), key).not.toBe("");
  });

  it("uses the same placeholders in both languages", () => {
    for (const key of keys) expect(new Set(placeholders(es[key])), key).toEqual(new Set(placeholders(en[key])));
  });

  it("keeps the account home's English in step with its measured help notes", () => {
    expect(en["home.cardIntro"]).toBe(ACCOUNT_CARD_INTRO);
    expect(en["home.help.withEvent"]).toBe(HELP_NOTES.withEvent.text);
    expect(en["home.help.noEvent"]).toBe(HELP_NOTES.noEvent.text);
    for (const state of ["on", "club", "off"] as const) expect(en[`home.security.${state}`]).toBe(SECURITY_NOTES[state].text);
  });

  it("matches each server line to words a server file really says", () => {
    const sources = [
      "app/api/sign-in/route.ts", "app/api/sign-in/passkey/route.ts", "app/api/sign-in/passkey/options/route.ts",
      "app/api/auth/mfa/challenge/route.ts", "app/api/attendee/sign-up/route.ts", "app/api/attendee/verify-email/route.ts",
      "app/api/attendee/verify-email/by-address/route.ts", "app/api/attendee/password-reset/request/route.ts",
      "app/api/attendee/password-reset/complete/route.ts", "app/api/attendee/sign-in-code/send/route.ts",
      "app/api/attendee/sign-in-code/verify/route.ts", "modules/attendee-accounts/sign-in-code-api-errors.ts",
      "modules/attendee-accounts/sign-in-code-service.ts", "components/passkey-unlock-button.tsx",
    ].filter((file) => { try { read(file); return true; } catch { return false; } }).map(read).join("\n");
    for (const key of keys.filter((candidate) => candidate.startsWith("server."))) expect(sources, en[key]).toContain(en[key].replace("We sent a new six-digit code. It works for 10 minutes.", "We sent a new six-digit code."));
  });
});

describe("translated files", () => {
  it.each(translatedFiles)("%s has no hard-coded screen text", (file) => {
    expect(hardCodedText(file)).toEqual([]);
  });

  it("finds hard-coded text when there is some", () => {
    expect(hardCodedText("components/account-coming-soon-notice.tsx").length + hardCodedText("components/sign-out-button.tsx").length).toBeGreaterThan(0);
  });

  it("covers every translated page", () => {
    const pages = translatedFiles.filter((file) => file.startsWith("app/") && file.endsWith("/page.tsx")).map((file) => file.replace(/^app|\/page\.tsx$/g, "").replace(/\/\([^)]+\)/g, ""));
    expect(pages.sort()).toEqual([...translatedPaths].sort());
    expect(isTranslatedPath("/account/")).toBe(true);
    expect(isTranslatedPath("/account/registrations")).toBe(true);
    expect(isTranslatedPath("/manage/abc")).toBe(true);
    expect(isTranslatedPath("/manage")).toBe(false);
    expect(isTranslatedPath("/manage/abc/more")).toBe(false);
    expect(isTranslatedPath("/account/groups")).toBe(false);
    expect(isTranslatedPath("/register/x")).toBe(false);
    expect(isTranslatedPath("/events/fall-retreat")).toBe(true);
    expect(isTranslatedPath("/events")).toBe(false);
    expect(isTranslatedPath("/events/fall-retreat/day-passes")).toBe(false);
  });
});

describe("the message helper", () => {
  it("chooses plural forms and fills placeholders", () => {
    expect(translator("en")("signIn.errorSummary", { count: 1 })).toBe("1 thing to fix before signing in");
    expect(translator("en")("signIn.errorSummary", { count: 2 })).toBe("2 things to fix before signing in");
    expect(translator("es")("signIn.errorSummary", { count: 1 })).toBe("1 cosa por corregir antes de iniciar sesión");
    expect(formatMessage("en", "{n, plural, =0 {none} other {# left}}", { n: 0 })).toBe("none");
  });

  it("falls back to English for a missing line", () => {
    const saved = es["common.signIn"];
    delete (es as Partial<typeof es>)["common.signIn"];
    expect(messageTemplate("es", "common.signIn")).toBe("Sign in");
    es["common.signIn"] = saved;
  });

  it("formats dates with Intl", () => {
    const date = new Date("2027-03-05T12:00:00Z");
    expect(formatDate("es", date, { month: "long", day: "numeric", timeZone: "UTC" })).toBe("5 de marzo");
    expect(formatDate("en", date, { month: "long", day: "numeric", timeZone: "UTC" })).toBe("March 5");
  });

  it("translates known server words and flags the rest as English", () => {
    expect(translateServerText("es", "Too many attempts. Try again later.")).toEqual({ text: "Demasiados intentos. Intente más tarde.", translated: true });
    expect(translateServerText("es", "Something new.")).toEqual({ text: "Something new.", translated: false });
    // The unsaved-changes dialog's untouched English messages.
    expect(translateServerText("es", "You have unsaved changes. Leave this page and discard them?")).toEqual({ text: es["unsaved.default"], translated: true });
    expect(translateServerText("en", "Something new.")).toEqual({ text: "Something new.", translated: true });
  });
});
