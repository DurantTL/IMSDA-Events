import { CsvImportError, parseCsvMatrix } from "@/modules/imports/csv-parser";
import { readXlsxMatrices, XlsxReadError } from "@/modules/imports/xlsx-reader";
import { HonorsGridError, type GridSheet } from "@/modules/honors/grid-import-domain";

export const HONORS_GRID_MAX_BYTES = 2_000_000;
const MAX_SHEETS = 30;
const UNREADABLE = "That spreadsheet could not be read. Save it again as an Excel (.xlsx) or CSV file.";

/** An uploaded honors grid as tabs of cells. Read in memory only; nothing is stored or logged. */
export function readHonorsGridFile(bytes: Uint8Array): GridSheet[] {
  if (bytes.length === 0) throw new HonorsGridError("That file is empty.");
  if (bytes.length > HONORS_GRID_MAX_BYTES) throw new HonorsGridError("That file is larger than 2 MB.");
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  try {
    if (isZip) {
      const sheets = readXlsxMatrices(bytes);
      if (sheets.length > MAX_SHEETS) throw new HonorsGridError(`That workbook has more than ${MAX_SHEETS} tabs.`);
      return sheets;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return [{ name: "Sheet 1", matrix: parseCsvMatrix(text.replace(/^\uFEFF/, "")) }];
  } catch (error) {
    if (error instanceof XlsxReadError || error instanceof CsvImportError || error instanceof TypeError) {
      throw new HonorsGridError(UNREADABLE);
    }
    throw error;
  }
}
