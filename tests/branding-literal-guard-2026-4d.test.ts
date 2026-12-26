import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { alertSiteName } from "@/modules/operations/alert-site-name";

/**
 * The branding guard (#2026, part 4d). Nothing the conference chooses is written into code: its name, abbreviations, web
 * address and the product name come from Platform settings. This reads every string, template and JSX text in `app/`,
 * `components/`, `modules/` and `lib/` (comments, identifiers, `tests/`, `scripts/`, `docs/`, `prisma/` and migrations are
 * not read) and fails on a literal that holds:
 *
 *   IMSDA, Iowa-Missouri (hyphen or dash), IA-MO or IA/MO, imsda.org, or the product name IMAdventist.
 *
 * A few literals are stable technical ids a visitor never reads, and changing them would break saved data, links or
 * subscribers. Each is allowed below by FILE and PATTERN with its reason, and every entry must still match something, so the
 * list cannot go stale. A new literal that fits none of them fails: use the setting (`loadBranding()`), or add an entry with a
 * reason a reviewer accepts. Event content (the Music Festival name that must match seeded form data) is listed as such.
 */

const ROOT = process.cwd();
const FOLDERS = ["app", "components", "modules", "lib"];
const FORBIDDEN = /IMSDA|Iowa[-\u2010-\u2015\u2212]Missouri|\bIA[-/]MO\b|imsda\.org|IMAdventist/i;

type Allowed = { file: string; pattern: RegExp; reason: string };

/**
 * Narrow patterns, one per kind of id. Each is anchored to the whole literal and starts with a lower-case `imsda` and a
 * separator, so none of them allows a bare "IMSDA", "IMAdventist", "imsda.org" or an email address.
 */
/** A browser storage key or a token, label or reference prefix: `imsda-events:draft:v1`, `imsda:manage-link:v1:`, `imsda-pass.v1.`. */
const DASH_OR_COLON_ID = /^imsda[-:][A-Za-z0-9][A-Za-z0-9:_-]*(\.v\d+\.?)?$/;
/** A cookie or a stored-prefix name written with underscores: `imsda_session`. */
const UNDERSCORE_ID = /^imsda_[a-z][a-z_]*$/;
/** A request header the server sets itself. */
const HEADER_ID = /^x-imsda-[a-z-]+$/;

const ALLOWED: Allowed[] = [];

/** A literal is allowed only when nothing forbidden is left once every part the entry's pattern matches is taken out: a second name beside an allowed id still fails. */
function allowedBy(entry: Allowed, text: string): boolean {
  if (!entry.pattern.test(text)) return false;
  const global = new RegExp(entry.pattern.source, entry.pattern.flags.includes("g") ? entry.pattern.flags : `${entry.pattern.flags}g`);
  return !FORBIDDEN.test(text.replace(global, " "));
}
function allow(reason: string, pattern: RegExp, ...files: string[]) {
  for (const file of files) ALLOWED.push({ file, pattern, reason });
}

// -- Browser storage keys: the keys people's browsers already hold (changing one forgets a draft, a dismissal or a layout).
allow("a localStorage or sessionStorage key already held in browsers", DASH_OR_COLON_ID,
  "app/(public)/account/(portal)/clubs/[organizationId]/page.tsx",
  "components/account-announcement-banner.tsx", "components/asset-issue-desk.tsx", "components/asset-return-panel.tsx",
  "components/attendee-community-board.tsx", "components/check-in-station.tsx", "components/check-in-workspace.tsx",
  "components/club-order-workspace.tsx", "components/coordinator-overview.tsx", "components/draft-created-guide.ts",
  "components/event-setup-checklist.tsx", "components/group-registration-flow.tsx",
  "components/template-cleanup-checklist.ts", "modules/checkin/domain.ts",
  "modules/checkin-stations/offline-queue.ts", "modules/club-rosters/roster-view.ts", "modules/forms/answer-draft.ts",
  "modules/forms/public-draft.ts", "lib/help-return.ts", "lib/install-card.ts", "lib/local-edit-draft.ts", "lib/recent-error-ids.ts",
);
allow("the sign-in handoff cookie name, already set in browsers during sign-in", /^imsda_attendee_oauth$/, "modules/security/oauth-handoff-cookie.ts");
allow("a localStorage key written with dots, already held in browsers", /^imsda\.registrationBuilder\.editorLayout\.v1$/, "components/registration-builder/editor-layout.ts");
allow("a localStorage key written with dots, already held in browsers", /^imsda\.passkeyOffer\.snoozedAt$/, "modules/attendee-accounts/passkey-offer.ts");
allow("the name of a page-level script global the unsaved-changes guard sets", /^__imsdaUnsavedGuard$/, "components/link-guard.ts");
allow("a translation-safety marker name in the page", /^imsda\.translationSafeDom$/, "lib/translation-safety.ts");

// -- Cookie and request header names: signed-in people hold these cookies; renaming one signs them out.
allow("a request header the server sets on its own requests", HEADER_ID, "modules/access/login-routing.ts");
allow("a cookie name that people's browsers already hold", UNDERSCORE_ID,
  "modules/access/admin-roles-domain.ts", "modules/access/passkey-sign-in.ts",
  "modules/account-merge/combined-passkey-sign-in-cookie.ts", "modules/attendee-accounts/passkey-sign-in.ts",
  "modules/attendee-accounts/return-destination.ts", "modules/attendee-accounts/session-store.ts",
  "modules/attendee-accounts/sign-up-prefill.ts", "modules/checkin-stations/domain.ts",
  "modules/organizations/act-as-origin.ts", "modules/security/session-cookies.ts",
);
allow("a cookie name written with dashes, already held in browsers", DASH_OR_COLON_ID, "modules/events/last-used-event-cookie.ts");

// -- Token prefixes, signing and encryption context labels, and stored reference prefixes: changing one invalidates what is already signed, sealed or stored.
allow("a token prefix, signing or key-derivation label, or stored reference prefix", DASH_OR_COLON_ID,
  "components/check-in-qr-decoding.ts", "components/check-in-scanner.tsx", "modules/access/password-breach-reachability.ts", "modules/access/password-breach.ts",
  "modules/access/passwords.ts", "modules/checkin/attendee-pass-token.ts", "modules/checkin/club-pass-token.ts",
  "modules/communications/email-preferences.ts", "modules/payments/hosted-return-presentation.ts",
  "modules/public-access/repository.ts", "modules/rate-limit/domain.ts", "modules/staff-invitations/link.ts", "lib/secret-box.ts",
  "modules/access/derived-link-token.ts",
);
allow("a key-derivation label written with a dot", /^imsda\.dataKeyring$/, "lib/data-key/keyring.ts");
allow("a placeholder token swapped out of a page before it is sent", /^__IMSDA_PRIVATE_MANAGE_(LINK|API)__$/, "modules/communications/manage-link.ts");
allow("the prefix of an id sent to the payment provider: stored ids keep matching", /^imsda(link)?_$/, "modules/payments/square-domain.ts");
allow("a database session setting a trigger reads (`set_config('imsda.…')`)", /set_config\('imsda\.[a-z_]+', 'on', true\)/,
  "modules/communications/message-retention.ts", "modules/events/deletion-repository.ts", "modules/health-records/snapshot-repository.ts", "modules/security/sealed-column-store.ts",
);
allow("passwords made of the product's own technical names are refused", /^imsda(events?)?$/, "modules/access/password-denylist.ts");

// -- Calendar and email identifiers: a repeat download matches held events by their UID; the Content-ID domain is only an id.
allow("the calendar event UID suffix: changing it would show every event twice to current subscribers", /^@imsda-events$/, "modules/calendar/domain.ts");
allow("the domain part of an email attachment's Content-ID", /^@imsda-events$/, "modules/communications/email-attachments.ts");
allow("the User-Agent of outgoing calendar imports: shown to no one, and some hosts allow or limit by it", /^IMSDA-Events-Calendar-Import$/, "modules/calendar/feed-fetch.ts");

// -- CSS classes and design tokens: hooks the embed script and stylesheets use.
allow("the CSS class the embed script finds the frame by", /class="imsda-embed"/, "modules/calendar/widget.ts", "modules/forms/embed.ts");
allow("the attribute, globals, class and message type the embed script and the frame use to find each other", /data-imsda-embed-root|__imsdaEmbedHostOrigins|imsdaEmbedScrollTop|imsda:embed|iframe\.imsda-embed/, "modules/forms/embed-scripts.ts");
allow("the CSS class the embed layout is found by", /^imsda-embed-layout$/, "app/(public)/embed/layout.tsx");
allow("a CSS class the message editor's styles hook onto", /^imsda-message-body$/, "components/message-body-editor.tsx");
allow("a `--imsda-*` design token", /^--imsda-[a-z-]+$/, "modules/registration-themes/resolve.ts");

// -- File names and stored choices.
allow("an `imadventist-*` image file path (the files are named for the product's symbol; a rename is a file move, not branding)", /^\/brand\/imadventist-[a-z0-9-]+\.png$/, "lib/brand.ts");
allow("the stored logo choice value: saved certificate links keep working", /^imadventist$/, "modules/club-certificates/logo.ts");
allow("the downloaded file name of a calendar feed or QR pass (not displayed on a page)", /filename="imsda-[a-z-]+\.(ics|svg|png)"/,
  "app/(public)/calendar/feed.ics/route.ts", "app/api/attendee/clubs/[organizationId]/events/[eventId]/club-pass/qr/route.ts",
  "app/api/attendee/registrations/[registrationId]/attendee-passes/[attendeeId]/qr/route.ts",
  "app/api/events/[eventId]/attendee-passes/[attendeeId]/qr/route.ts", "app/api/events/[eventId]/clubs/[organizationId]/club-pass/qr/route.ts",
  "app/api/public/manage/[token]/attendee-passes/[attendeeId]/qr/route.ts",
);

// -- Legacy values kept so stored data stays byte-identical or is cleaned up.
allow("SIGNATURE_NAMES: the old closing names stripped from earlier saved messages (a clean-up list, not display text)", /^(IMAdventist|IMSDA Events)$/, "modules/communications/email-layout.ts");
allow("the creator text of an invoice stored before its product name was kept (a rebuild must come out byte-identical)", /^IMAdventist$/, "modules/invoices/invoice-pdf.ts");

// -- Links to this repository, and names of the server's own files and variables.
allow("a link to this project's GitHub repository", /github\.com\/DurantTL\/imsda-events/i,
  "app/(workspace)/admin/page.tsx", "components/setup-help.tsx", "modules/help/guides.ts", "modules/system-admin/readiness-copy.ts",
);
allow("the names of the conference host's own server files and variables in the heartbeat and backup set-up steps", /imsda-events-backup-read|imsda-heartbeat|IMSDA_HEARTBEAT_TOKEN/, "modules/setup-help/system-setup-steps.ts");

// -- Event content, not branding: it must match seeded data.
allow("event content, not branding: the Music Festival name must match the seeded form template (prisma/seed-data/form-templates/music-festival.json)", /Iowa-Missouri Music Festival/, "modules/event-templates/starters.ts");

function sourceFiles(folder: string): string[] {
  return readdirSync(join(ROOT, folder), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.split("/").some((part) => part === "node_modules" || part === ".next"));
}

/** Every string, template and JSX text in a source file: what could reach a screen, a file or a message. Comments are not read. */
function literals(path: string): Array<{ line: number; text: string }> {
  const source = readFileSync(path, "utf8");
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: Array<{ line: number; text: string }> = [];
  const visit = (node: ts.Node) => {
    let text: string | null = null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node)) text = node.text;
    if (text !== null && FORBIDDEN.test(text)) found.push({ line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, text });
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("no conference name in code (#2026 4d)", () => {
  const used = new Set<Allowed>();
  const unlisted: string[] = [];
  for (const folder of FOLDERS) {
    for (const path of sourceFiles(folder)) {
      const file = relative(ROOT, path).split("\\").join("/");
      for (const { line, text } of literals(path)) {
        const entry = ALLOWED.find((candidate) => candidate.file === file && allowedBy(candidate, text));
        if (entry) used.add(entry);
        else unlisted.push(`${file}:${line}: ${text.replace(/\s+/g, " ").slice(0, 110)}`);
      }
    }
  }

  it("finds no literal outside the allowlist", () => {
    expect(unlisted, "Use loadBranding() (or useBranding() in a client component) instead of writing a name, or add an allowlist entry with a reason.").toEqual([]);
  });

  it("has no allowlist entry that matches nothing, so the list stays short and true", () => {
    expect(ALLOWED.filter((entry) => !used.has(entry)).map((entry) => `${entry.file} ${entry.pattern}`)).toEqual([]);
  });

  it("gives every entry a reason and a real file", () => {
    for (const entry of ALLOWED) {
      expect(entry.reason.length, entry.file).toBeGreaterThan(15);
      expect(() => readFileSync(join(ROOT, entry.file), "utf8"), entry.file).not.toThrow();
    }
  });

  it("catches what it is meant to: a name in a string, a template or JSX text, in any spelling", () => {
    for (const sample of ["IMSDA Events", "the Iowa-Missouri Conference", "Iowa\u2013Missouri", "IA-MO", "IA/MO", "https://events.imsda.org", "IMAdventist", "imsda.org"]) {
      expect(FORBIDDEN.test(sample), sample).toBe(true);
    }
    for (const sample of ["Example Conference", "Iowa City", "Missouri River", "MIA-MOVE"]) {
      expect(FORBIDDEN.test(sample), sample).toBe(false);
    }
  });

  it("allows no bare name, address or email through any id pattern, and a second name beside an id still fails", () => {
    // The entries that must hold the old product name exactly: a stored closing name, a stored logo choice, a stored PDF creator, and a password the product refuses.
    const legacy = new Set(["modules/access/password-denylist.ts", "modules/communications/email-layout.ts", "modules/club-certificates/logo.ts", "modules/invoices/invoice-pdf.ts"]);
    const bare = ["IMSDA", "IMSDA Events", "imsda", "IMAdventist", "imsda.org", "events.imsda.org", "https://events.imsda.org", "support@imsda.org", "youth@imsda.org", "Iowa-Missouri Conference", "IA-MO", "IA/MO"];
    for (const entry of ALLOWED.filter((candidate) => !legacy.has(candidate.file))) {
      for (const sample of bare) expect(allowedBy(entry, sample), `${entry.file} ${entry.pattern} allows "${sample}"`).toBe(false);
    }
    const storage = ALLOWED.find((entry) => entry.pattern === DASH_OR_COLON_ID)!;
    expect(allowedBy(storage, "imsda-events:draft:v1")).toBe(true);
    expect(allowedBy(storage, "imsda-events:draft:v1 for the IMSDA Events team")).toBe(false);
    expect(allowedBy(storage, "imsda-events.imsda.org")).toBe(false);
  });
});

describe("operator alerts name the site by its address (#2026 4d)", () => {
  it("is the host, and a neutral phrase when there is no address", () => {
    expect(alertSiteName("https://events.example.org/some/path")).toBe("events.example.org");
    expect(alertSiteName("http://localhost:3000")).toBe("localhost");
    expect(alertSiteName("")).toBe("This site");
    expect(alertSiteName(undefined)).toBe("This site");
    expect(alertSiteName("not a web address")).toBe("This site");
  });
});
