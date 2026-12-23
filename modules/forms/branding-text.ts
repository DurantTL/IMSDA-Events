/**
 * Named placeholders in built-in form text (#2026, part 4d). The conference's own name, abbreviation and contact details
 * live in Platform settings; a built-in form's wording holds a placeholder such as `{shortName}` where the name goes, and the
 * text is filled from the branding when the template is synced or a form is made from it.
 *
 * Pure and free of I/O. Only the names below are replaced: any other brace text is left exactly as it is, the replaced value
 * is never read again for placeholders, and nothing here changes the wording around a name. With the seeded settings the filled
 * text is byte-identical to the wording the forms had before (`tests/branding-form-text-2026-4d.test.ts`).
 */
import type { Branding } from "@/modules/system-admin/branding-domain";

type TextBranding = Pick<Branding, "organizationName" | "shortName" | "conferenceAbbreviation"> & Partial<Pick<Branding, "generalHelpPhone" | "clubHelpEmail">>;

/** "the Iowa-Missouri Conference of Seventh-day Adventists": always "the", never doubled when the name already starts with it. */
export function theName(name: string): string {
  return /^the\s/i.test(name) ? name.replace(/^the\s+/i, "the ") : `the ${name}`;
}

/**
 * The youth department's contact line for a form's help text: phone and email when both are set, one of them when only one is,
 * and nothing (so the line is left off) when neither is.
 */
export function youthDepartmentContactLine(branding: Partial<Pick<Branding, "generalHelpPhone" | "clubHelpEmail">>): string {
  const { generalHelpPhone: phone, clubHelpEmail: email } = branding;
  if (phone && email) return `Questions? Call the Youth Department at ${phone} or email ${email}`;
  if (phone) return `Questions? Call the Youth Department at ${phone}`;
  if (email) return `Questions? Email the Youth Department at ${email}`;
  return "";
}

/** The same line in Spanish, for the Spanish forms, in the words of the conference's Spanish application. */
export function youthDepartmentContactLineEs(branding: Partial<Pick<Branding, "generalHelpPhone" | "clubHelpEmail">>): string {
  const { generalHelpPhone: phone, clubHelpEmail: email } = branding;
  const call = phone ? `Si tiene alguna pregunta, no dude en llamar al ${phone} para el Departamento de Juventud.` : "";
  if (!email) return call;
  return call ? `${call} Envíe un correo electrónico a: ${email}` : `Si tiene alguna pregunta, envíe un correo electrónico al Departamento de Juventud: ${email}`;
}

/** Every placeholder a built-in form's text may use, with the value each takes. */
export function brandingTextValues(branding: TextBranding): Record<string, string> {
  return {
    organizationName: branding.organizationName,
    theOrganizationName: theName(branding.organizationName),
    shortName: branding.shortName,
    /** "IA-MO", as the conference writes it in a hyphenated name. Short on purpose: a built-in form's text has a length limit. */
    abbreviation: branding.conferenceAbbreviation,
    /** "IA/MO": an all-capitals abbreviation joined with hyphens, written with slashes where the paper form does. Any other name is left as it is. */
    abbreviationSlash: /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(branding.conferenceAbbreviation) ? branding.conferenceAbbreviation.replace(/-/g, "/") : branding.conferenceAbbreviation,
    youthDepartmentContactLine: youthDepartmentContactLine(branding),
    youthDepartmentContactLineEs: youthDepartmentContactLineEs(branding),
  };
}

export const BRANDING_TEXT_PLACEHOLDERS = Object.keys(brandingTextValues({
  organizationName: "", shortName: "", conferenceAbbreviation: "",
}));

const PLACEHOLDER = /\{([A-Za-z]+)\}/g;

function fillString(text: string, values: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (whole, name: string) => (Object.hasOwn(values, name) ? values[name]! : whole));
}

/** The text with each known placeholder replaced; unknown braces stay. */
export function fillBrandingText(text: string, branding: TextBranding): string {
  return fillString(text, brandingTextValues(branding));
}

/**
 * Any JSON-like value (strings, arrays, plain objects) with every string filled. Other values are returned as they are. A part
 * with nothing to fill is returned as the same object, so a template without placeholders comes back untouched.
 */
export function fillBrandingDeep<T>(value: T, branding: TextBranding): T {
  const values = brandingTextValues(branding);
  const fill = (input: unknown): unknown => {
    if (typeof input === "string") return fillString(input, values);
    if (Array.isArray(input)) {
      const items = input.map(fill);
      return items.every((item, index) => item === input[index]) ? input : items;
    }
    if (input && typeof input === "object" && Object.getPrototypeOf(input) === Object.prototype) {
      const entries = Object.entries(input).map(([key, entry]) => [key, fill(entry)] as const);
      return entries.every(([key, entry]) => entry === (input as Record<string, unknown>)[key]) ? input : Object.fromEntries(entries);
    }
    return input;
  };
  return fill(value) as T;
}

/** Every placeholder name still in a text or value (for tests and a last check): a known name left over means it was not filled. */
export function remainingPlaceholders(value: unknown): string[] {
  const found = new Set<string>();
  const walk = (input: unknown) => {
    if (typeof input === "string") for (const match of input.matchAll(PLACEHOLDER)) found.add(match[1]!);
    else if (Array.isArray(input)) input.forEach(walk);
    else if (input && typeof input === "object") Object.values(input).forEach(walk);
  };
  walk(value);
  return [...found];
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The most a placeholder's value may hold: a name, or for the contact line a phone and an address too. Never line breaks, braces or tags. */
const SLOT_LIMIT: Record<string, number> = { youthDepartmentContactLine: 400, youthDepartmentContactLineEs: 400 };
const DEFAULT_SLOT_LIMIT = 150;

/**
 * Whether a stored string is the raw text with each known placeholder holding a value. A placeholder's value is read from its
 * first place in the template (`values` is shared by every string of one template); every later place must hold the same
 * value, so the stored text equals the raw text filled with those values, word for word. Text deleted beside a placeholder
 * that appears more than once therefore never matches.
 *
 * Limit: a placeholder used only once in a template (for example `{shortName}` in the TLT Application description) has no
 * second place to tie its value to, so words removed right beside it are read as part of the name. When changing the wording
 * next to a single-use placeholder, also bump that template's version by hand so the sync writes it.
 */
function stringMatchesRaw(stored: string, raw: string, values: Map<string, string>): boolean {
  const names = new Set(BRANDING_TEXT_PLACEHOLDERS);
  const groups: string[] = [];
  let source = "";
  let last = 0;
  for (const match of raw.matchAll(PLACEHOLDER)) {
    const name = match[1]!;
    if (!names.has(name)) continue;
    source += escapeRegex(raw.slice(last, match.index));
    if (values.has(name)) source += escapeRegex(values.get(name)!);
    else if (groups.includes(name)) source += `\\k<${name}>`;
    else {
      groups.push(name);
      source += `(?<${name}>[^\\r\\n<>{}]{0,${SLOT_LIMIT[name] ?? DEFAULT_SLOT_LIMIT}}?)`;
    }
    last = match.index + match[0].length;
  }
  source += escapeRegex(raw.slice(last));
  const found = new RegExp(`^${source}$`).exec(stored);
  if (!found) return false;
  for (const name of groups) values.set(name, found.groups![name]!);
  return true;
}

function matchesWith(stored: unknown, raw: unknown, values: Map<string, string>): boolean {
  if (typeof raw === "string") return typeof stored === "string" && stringMatchesRaw(stored, raw, values);
  if (Array.isArray(raw)) return Array.isArray(stored) && stored.length === raw.length && raw.every((item, index) => matchesWith(stored[index], item, values));
  if (raw && typeof raw === "object") {
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return false;
    const rawEntries = Object.entries(raw).filter(([, value]) => value !== undefined);
    const storedRecord = stored as Record<string, unknown>;
    const storedKeys = Object.keys(storedRecord).filter((key) => storedRecord[key] !== undefined);
    return storedKeys.length === rawEntries.length && rawEntries.every(([key, value]) => matchesWith(storedRecord[key], value, values));
  }
  return stored === raw;
}

/**
 * Whether a stored value is the raw (unfilled) value with the names left open: the same shape and words, each placeholder
 * holding whatever name was stored. A built-in template versioned by content uses this, so a changed name never counts as
 * changed content (#2026): only a change to the code's own wording does.
 */
export function matchesUnfilledTemplate(stored: unknown, raw: unknown): boolean {
  return matchesWith(stored, raw, new Map());
}
