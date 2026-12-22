import { CsvImportError, parseCsvMatrix } from "@/modules/imports/csv-parser";
import { readXlsxMatrices, XlsxReadError, xlsxUses1904Dates } from "@/modules/imports/xlsx-reader";
import { MAX_YMMS_COLUMNS, MAX_YMMS_FILE_BYTES, MAX_YMMS_ROWS } from "@/modules/club-imports/ymms-domain";

/** Reads an uploaded YMMS export (CSV or .xlsx) in memory (#842). Nothing is written to disk or logged. */

export class YmmsImportError extends Error {
  constructor(message: string, public readonly status: 400 | 404 | 409 | 413 = 400, public readonly code = "YMMS_IMPORT_INVALID") {
    super(message);
    this.name = "YmmsImportError";
  }
}

const TOO_MANY_ROWS = `That file has more than ${MAX_YMMS_ROWS} people. Export one club at a time.`;
const TOO_MANY_COLUMNS = `That file has more than ${MAX_YMMS_COLUMNS} columns.`;

const isZip = (bytes: Uint8Array) => bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

export type YmmsSheet = { headers: string[]; matrix: string[][]; spreadsheet: boolean; date1904: boolean };

export function readYmmsFile(bytes: Uint8Array): YmmsSheet {
  if (bytes.length === 0) throw new YmmsImportError("That file is empty.");
  if (bytes.length > MAX_YMMS_FILE_BYTES) throw new YmmsImportError("That file is larger than 2 MB. Export one club at a time.", 413);
  const spreadsheet = isZip(bytes);
  let matrix: string[][];
  let date1904 = false;
  try {
    if (spreadsheet) {
      const sheets = readXlsxMatrices(bytes, { maxRows: MAX_YMMS_ROWS + 1, maxColumns: MAX_YMMS_COLUMNS, maxSheets: 10, maxCellLength: 300, maxTotalBytes: 20_000_000 })
        .filter((sheet) => sheet.matrix.length > 0);
      if (sheets.length > 1) throw new YmmsImportError("That workbook has more than one tab with rows. Keep only the member list tab.");
      matrix = sheets[0]?.matrix ?? [];
      date1904 = xlsxUses1904Dates(bytes);
    } else {
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new YmmsImportError("That file isn't a UTF-8 CSV or an .xlsx workbook.");
      }
      matrix = parseCsvMatrix(text.replace(/^\uFEFF/, ""));
    }
  } catch (error) {
    if (error instanceof XlsxReadError) throw new YmmsImportError(error.message);
    if (error instanceof CsvImportError) throw new YmmsImportError("That CSV file could not be read: it is empty or has an unterminated quote.");
    throw error;
  }
  if (matrix.length < 2) throw new YmmsImportError("That file needs a row of column names and at least one person.");
  if (matrix.length - 1 > MAX_YMMS_ROWS) throw new YmmsImportError(TOO_MANY_ROWS);
  if (matrix.some((row) => row.length > MAX_YMMS_COLUMNS)) throw new YmmsImportError(TOO_MANY_COLUMNS);
  const headers = Array.from({ length: matrix[0]!.length }, (_, index) => (matrix[0]![index] ?? "").trim().slice(0, 80));
  return { headers, matrix, spreadsheet, date1904 };
}
