import { CsvImportError, parseCsvMatrix } from "@/modules/imports/csv-parser";
import { readXlsxMatrices, XlsxReadError, XlsxSizeError } from "@/modules/imports/xlsx-reader";
import { HonorsGridError, type GridSheet } from "@/modules/honors/grid-import-domain";

export const HONORS_GRID_MAX_BYTES = 5_000_000;
const MAX_SHEETS = 30;
const MAX_ENTRIES = 2_000;
export const GRID_MAX_ROWS = 2_000;
export const GRID_MAX_COLUMNS = 1_200;
const GRID_MAX_CELLS = 500_000;
const GRID_MAX_CELL_LENGTH = 200;
const MAX_INFLATED_BYTES = 20_000_000;
const UNREADABLE = "That spreadsheet could not be read. Save it again as an Excel (.xlsx) or CSV file.";
const TOO_BIG = `That spreadsheet is too big. Keep it under ${GRID_MAX_ROWS.toLocaleString("en-US")} rows and ${GRID_MAX_COLUMNS} columns, with only the honors grid in it.`;

function readCsv(bytes: Uint8Array): GridSheet[] {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Excel on Windows often saves CSV in its own Western encoding. A zero byte means it isn't text at all.
    if (bytes.includes(0)) throw new HonorsGridError(UNREADABLE);
    text = new TextDecoder("windows-1252").decode(bytes);
  }
  try {
    return [{ name: "Sheet 1", matrix: parseCsvMatrix(text.replace(/^\uFEFF/, "")) }];
  } catch (error) {
    if (error instanceof CsvImportError) throw new HonorsGridError(UNREADABLE);
    throw error;
  }
}

function readWorkbook(bytes: Uint8Array): GridSheet[] {
  try {
    return readXlsxMatrices(bytes, { tabNames: true, maxEntries: MAX_ENTRIES, hiddenRows: true, maxSheets: MAX_SHEETS, maxCellLength: GRID_MAX_CELL_LENGTH, maxTotalBytes: MAX_INFLATED_BYTES, maxRows: GRID_MAX_ROWS, maxColumns: GRID_MAX_COLUMNS, maxTotalCells: GRID_MAX_CELLS });
  } catch (error) {
    // A damaged file can also run the reader off the end of its bytes (RangeError).
    if (error instanceof XlsxReadError && error.message.includes(" tabs.")) throw new HonorsGridError(error.message);
    if (error instanceof XlsxSizeError) throw new HonorsGridError(TOO_BIG);
    if (error instanceof XlsxReadError || error instanceof RangeError) throw new HonorsGridError(UNREADABLE);
    throw error;
  }
}

/** Sizes are checked before anything walks the grid, and long cells are cut. */
function bounded(sheets: GridSheet[]): GridSheet[] {
  let cells = 0;
  return sheets.map((sheet) => {
    if (sheet.matrix.length > GRID_MAX_ROWS) throw new HonorsGridError(TOO_BIG);
    let width = 0;
    for (const row of sheet.matrix) width = Math.max(width, row.length);
    cells += width * sheet.matrix.length;
    if (width > GRID_MAX_COLUMNS || cells > GRID_MAX_CELLS) throw new HonorsGridError(TOO_BIG);
    return { ...sheet, name: sheet.name.slice(0, GRID_MAX_CELL_LENGTH), matrix: sheet.matrix.map((row) => row.map((cell) => cell.slice(0, GRID_MAX_CELL_LENGTH))) };
  });
}

/** An uploaded honors grid as tabs of cells. Read in memory only; nothing is stored or logged. */
export function readHonorsGridFile(bytes: Uint8Array): GridSheet[] {
  if (bytes.length === 0) throw new HonorsGridError("That file is empty.");
  if (bytes.length > HONORS_GRID_MAX_BYTES) throw new HonorsGridError("That file is larger than 5 MB.");
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  return bounded(isZip ? readWorkbook(bytes) : readCsv(bytes));
}
