import { CsvImportError } from "@/modules/imports/csv-parser";
import type { Wr26BundleFile } from "@/modules/imports/wr26-bundle";

// Candidate tab names per WR26 bundle sheet. wr26-bundle's own sheetKey()
// normalization (lowercase, strip non-alphanumerics) means any of these
// spellings resolve to the same canonical sheet once fetched.
const TAB_CANDIDATES: Record<string, string[]> = {
  registrations: ["Registrations"],
  attendees: ["Attendees"],
  seminars: ["Seminars"],
  seminarpreferences: ["SeminarPreferences", "Seminar Preferences"],
  waitlist: ["Waitlist"],
  promocodes: ["PromoCodes", "Promo Codes"],
  refunds: ["Refunds"],
  checkins: ["CheckIns", "Check Ins", "Check-Ins"],
  transferlog: ["TransferLog", "Transfer Log"],
};

const REQUIRED_SHEET_KEYS = ["registrations", "attendees"] as const;

const GOOGLE_SHEET_URL_PATTERN = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/;

export function extractGoogleSheetId(url: string) {
  return url.trim().match(GOOGLE_SHEET_URL_PATTERN)?.[1] ?? null;
}

function looksLikeCsv(text: string) {
  const trimmed = text.trimStart().toLowerCase();
  return trimmed.length > 0 && !trimmed.startsWith("<!doctype") && !trimmed.startsWith("<html");
}

// Limits applied before anything is parsed or saved as a preview. A real WR26
// export is far smaller than every one of these.
export const SHEET_FETCH_TIMEOUT_MS = 15_000;
export const SHEET_TOTAL_TIMEOUT_MS = 90_000;
export const SHEET_MAX_TAB_BYTES = 5 * 1024 * 1024;
export const SHEET_MAX_TOTAL_BYTES = 20 * 1024 * 1024;
export const SHEET_MAX_ROWS = 20_000;
export const SHEET_MAX_COLUMNS = 200;
/** The loop below visits each fixed candidate name once, so this is also the most requests one import makes. */
export const SHEET_MAX_TAB_REQUESTS = Object.values(TAB_CANDIDATES).reduce((sum, names) => sum + names.length, 0);

const TOO_BIG_MESSAGE =
  "That Google Sheet is too large to import in one step. Remove unused rows or tabs, or split it into smaller sheets.";

function importError(message: string) {
  return new CsvImportError("INVALID_CSV", message);
}

/** Reads a response body as text, stopping as soon as `maxBytes` is passed. Returns null when the cap is hit. */
async function readCapped(response: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) {
    const text = await response.text();
    return Buffer.byteLength(text) > maxBytes ? null : text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Rows and columns of a CSV, counted without parsing it. Columns come from the first row because the Sheets CSV output is rectangular. Quoted line breaks count as rows, which only errs on the safe side. */
export function measureCsv(text: string) {
  let rows = 0;
  let columns = 1;
  let inQuotes = false;
  let sawContent = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') inQuotes = !inQuotes;
    else if (!inQuotes && char === ",") {
      if (rows === 0) columns += 1;
    } else if (!inQuotes && char === "\n") {
      if (sawContent) rows += 1;
      sawContent = false;
      continue;
    }
    if (char !== "\r") sawContent = true;
  }
  if (sawContent) rows += 1;
  return { rows, columns };
}

type TabBudget = { deadline: number; bytesLeft: number };

async function fetchTab(spreadsheetId: string, tabName: string, budget: TabBudget) {
  const endpoint = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tabName)}`;
  const remainingMs = budget.deadline - Date.now();
  if (remainingMs <= 0) throw importError("Reading the Google Sheet took too long. Try again in a few minutes.");
  const signal = AbortSignal.timeout(Math.min(SHEET_FETCH_TIMEOUT_MS, remainingMs));
  let text: string | null;
  try {
    const response = await fetch(endpoint, { redirect: "follow", signal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    text = await readCapped(response, Math.min(SHEET_MAX_TAB_BYTES, budget.bytesLeft));
  } catch (error) {
    if (signal.aborted || (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))) {
      throw importError("Google Sheets did not answer in time. Try again in a few minutes.");
    }
    return null;
  }
  if (text === null) throw importError(TOO_BIG_MESSAGE);
  if (!looksLikeCsv(text)) return null;
  const { rows, columns } = measureCsv(text);
  if (rows > SHEET_MAX_ROWS || columns > SHEET_MAX_COLUMNS) throw importError(TOO_BIG_MESSAGE);
  // Only tabs that are kept count toward the total.
  budget.bytesLeft -= Buffer.byteLength(text);
  return text;
}

// Reads one shared-view Google Sheet (each WR26 sheet as its own tab) and
// returns it in the same shape the manual multi-CSV WR26 bundle upload uses,
// so both paths share one parser, preview, and commit flow. This is a
// one-time, read-only pull for migrating legacy WR26 registrations into
// IMAdventist — it never writes back to the sheet.
export async function fetchWr26BundleFromGoogleSheet(url: string): Promise<Wr26BundleFile[]> {
  const spreadsheetId = extractGoogleSheetId(url);
  if (!spreadsheetId) {
    throw new CsvImportError(
      "INVALID_CSV",
      "That doesn't look like a Google Sheets link. Copy the full URL from the address bar.",
    );
  }
  const files: Wr26BundleFile[] = [];
  const budget: TabBudget = { deadline: Date.now() + SHEET_TOTAL_TIMEOUT_MS, bytesLeft: SHEET_MAX_TOTAL_BYTES };
  for (const [key, candidates] of Object.entries(TAB_CANDIDATES)) {
    for (const candidate of candidates) {
      const text = await fetchTab(spreadsheetId, candidate, budget);
      if (text) {
        files.push({ name: `${key}.csv`, text });
        break;
      }
    }
  }
  const foundKeys = new Set(files.map((file) => file.name.replace(/\.csv$/i, "")));
  const missingRequired = REQUIRED_SHEET_KEYS.filter((key) => !foundKeys.has(key));
  if (missingRequired.length > 0) {
    throw new CsvImportError(
      "MISSING_COLUMNS",
      'This Google Sheet needs tabs named "Registrations" and "Attendees", and must be shared as "Anyone with the link can view".',
    );
  }
  return files;
}
