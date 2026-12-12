import { afterEach, describe, expect, it, vi } from "vitest";
import { CsvImportError } from "@/modules/imports/csv-parser";
import {
  extractGoogleSheetId,
  fetchWr26BundleFromGoogleSheet,
  measureCsv,
  SHEET_MAX_COLUMNS,
  SHEET_MAX_ROWS,
  SHEET_MAX_TAB_BYTES,
  SHEET_MAX_TAB_REQUESTS,
} from "@/modules/imports/google-sheets";

const SHEET_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
const SHEET_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=0`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("extractGoogleSheetId", () => {
  it("pulls the spreadsheet id out of a normal share link", () => {
    expect(extractGoogleSheetId(SHEET_URL)).toBe(SHEET_ID);
  });

  it("returns null for a link that isn't a Google Sheet", () => {
    expect(extractGoogleSheetId("https://example.test/not-a-sheet")).toBeNull();
  });
});

describe("fetchWr26BundleFromGoogleSheet", () => {
  it("rejects a URL that isn't a Google Sheets link before making any request", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(fetchWr26BundleFromGoogleSheet("https://example.test/sheet"))
      .rejects.toBeInstanceOf(CsvImportError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("fetches each recognized tab by name and returns WR26 bundle files", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      const url = new URL(input);
      const sheetName = url.searchParams.get("sheet");
      if (sheetName === "Registrations") {
        return new Response("Registration ID,First Name\nREG-1,Avery\n", { status: 200 });
      }
      if (sheetName === "Attendees") {
        return new Response("Attendee ID,Registration ID\nATT-1,REG-1\n", { status: 200 });
      }
      return new Response("<HTML><body>Invalid query</body></HTML>", { status: 400 });
    }));

    const files = await fetchWr26BundleFromGoogleSheet(SHEET_URL);
    const names = files.map((file) => file.name).sort();
    expect(names).toEqual(["attendees.csv", "registrations.csv"]);
  });

  it("fails clearly when the sheet is missing required tabs", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<HTML>error</HTML>", { status: 400 })));
    await expect(fetchWr26BundleFromGoogleSheet(SHEET_URL))
      .rejects.toMatchObject({ code: "MISSING_COLUMNS" });
  });
});

describe("fetch limits", () => {
  const csv = (body: string) => new Response(body, { status: 200 });
  const tabName = (input: string) => new URL(input).searchParams.get("sheet");

  it("passes a timeout signal to every request", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      const name = tabName(input);
      if (name === "Registrations") return csv("Registration ID\nREG-1\n");
      if (name === "Attendees") return csv("Attendee ID\nATT-1\n");
      return new Response("<HTML></HTML>", { status: 400 });
    }));
    await fetchWr26BundleFromGoogleSheet(SHEET_URL);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
  });

  it("makes no more requests than the fixed tab list allows", async () => {
    const fetchSpy = vi.fn(async () => new Response("<HTML></HTML>", { status: 400 }));
    vi.stubGlobal("fetch", fetchSpy);
    await fetchWr26BundleFromGoogleSheet(SHEET_URL).catch(() => undefined);
    expect(fetchSpy.mock.calls.length).toBeLessThanOrEqual(SHEET_MAX_TAB_REQUESTS);
  });

  it("answers a timeout in plain words", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new DOMException("timed out", "TimeoutError");
    }));
    await expect(fetchWr26BundleFromGoogleSheet(SHEET_URL)).rejects.toMatchObject({
      code: "INVALID_CSV",
      message: expect.stringMatching(/did not answer in time/),
    });
  });

  it("stops reading a tab that passes the byte limit, without finishing the download", async () => {
    let pulled = 0;
    const chunk = new Uint8Array(1024 * 1024).fill(65);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(chunk);
        if (pulled > 100) controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));
    await expect(fetchWr26BundleFromGoogleSheet(SHEET_URL)).rejects.toMatchObject({
      code: "INVALID_CSV",
      message: expect.stringMatching(/too large/),
    });
    expect(pulled).toBeLessThan(20);
  });

  it("refuses a tab whose declared size is over the limit", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response("a,b\n1,2\n", { status: 200, headers: { "content-length": String(SHEET_MAX_TAB_BYTES + 1) } })));
    await expect(fetchWr26BundleFromGoogleSheet(SHEET_URL)).rejects.toMatchObject({ message: expect.stringMatching(/too large/) });
  });

  it("refuses a tab with too many rows or columns before returning it", async () => {
    const manyRows = "id\n" + "x\n".repeat(SHEET_MAX_ROWS + 5);
    vi.stubGlobal("fetch", vi.fn(async () => csv(manyRows)));
    await expect(fetchWr26BundleFromGoogleSheet(SHEET_URL)).rejects.toMatchObject({ message: expect.stringMatching(/too large/) });

    const manyColumns = Array.from({ length: SHEET_MAX_COLUMNS + 1 }, (_, i) => `c${i}`).join(",") + "\n1\n";
    vi.stubGlobal("fetch", vi.fn(async () => csv(manyColumns)));
    await expect(fetchWr26BundleFromGoogleSheet(SHEET_URL)).rejects.toMatchObject({ message: expect.stringMatching(/too large/) });
  });
});

describe("measureCsv", () => {
  it("counts rows and header columns, ignoring commas inside quotes", () => {
    expect(measureCsv('a,b,c\n1,"x,y",3\n')).toEqual({ rows: 2, columns: 3 });
    expect(measureCsv("")).toEqual({ rows: 0, columns: 1 });
    expect(measureCsv("a\r\nb")).toEqual({ rows: 2, columns: 1 });
  });
});
