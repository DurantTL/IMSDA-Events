import { CsvImportError, parseCsvMatrix } from "@/modules/imports/csv-parser";
import { readXlsxMatrices, XLSX_TRUNCATED_MESSAGE, XlsxReadError } from "@/modules/imports/xlsx-reader";

/**
 * Reads an uploaded Cognito Forms export (#878) in memory: a CSV (one file per
 * sheet) or an Excel workbook (.xlsx, all sheets). Nothing is written to disk and
 * nothing is logged; the caller gets rows keyed by the header text and decides
 * what they mean. This file never sees a health value except to hand it on.
 *
 * Workbooks are read by the shared bounded reader, `modules/imports/xlsx-reader.ts`.
 */

export const MAX_HEALTH_IMPORT_FILE_BYTES = 8_000_000;
export const MAX_HEALTH_IMPORT_FILES = 4;
export const MAX_HEALTH_IMPORT_ROWS = 3_000;

export class HealthImportFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HealthImportFileError";
  }
}

export type SheetRows = { headers: string[]; rows: Array<Record<string, string>> };

// ---------------------------------------------------------------------------
// CSV

function sheetFromMatrix(matrix: string[][]): SheetRows {
  const headers = matrix[0]!.map((header) => header.replace(/^﻿/, "").trim());
  if (headers.every((header) => header === "")) throw new HealthImportFileError("A file has no header row.");
  if (matrix.length - 1 > MAX_HEALTH_IMPORT_ROWS) throw new HealthImportFileError(`A sheet has more than ${MAX_HEALTH_IMPORT_ROWS.toLocaleString("en-US")} rows. Export fewer entries at a time.`);
  const rows = matrix.slice(1).map((values) => {
    const row: Record<string, string> = {};
    headers.forEach((header, index) => {
      if (header) row[header] = (values[index] ?? "").trim();
    });
    return row;
  });
  return { headers, rows };
}

export function readCsvSheet(bytes: Uint8Array): SheetRows {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new HealthImportFileError("A CSV file isn't UTF-8 text. Export it again from Cognito Forms.");
  }
  try {
    return sheetFromMatrix(parseCsvMatrix(text));
  } catch (error) {
    if (error instanceof CsvImportError) throw new HealthImportFileError("A CSV file could not be read: it is empty or has an unterminated quote.");
    throw error;
  }
}

export function readXlsxSheets(bytes: Uint8Array): SheetRows[] {
  try {
    // A sheet with no header row (an empty sheet) is skipped; one that has headers but no data is kept.
    return readXlsxMatrices(bytes).filter((sheet) => sheet.matrix.length > 0).map((sheet) => sheetFromMatrix(sheet.matrix));
  } catch (error) {
    if (error instanceof XlsxReadError) {
      throw new HealthImportFileError(error.message === XLSX_TRUNCATED_MESSAGE ? `${error.message} Export it again from Cognito Forms.` : error.message);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Any upload

const isZip = (bytes: Uint8Array) => bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

/** Every sheet in the uploaded files, as rows keyed by the header text. CSV is one sheet per file. */
export function readHealthImportFiles(files: Array<{ bytes: Uint8Array }>): SheetRows[] {
  if (files.length === 0) throw new HealthImportFileError("Choose the Cognito export file first.");
  if (files.length > MAX_HEALTH_IMPORT_FILES) throw new HealthImportFileError(`Choose at most ${MAX_HEALTH_IMPORT_FILES} files.`);
  const sheets: SheetRows[] = [];
  for (const file of files) {
    if (file.bytes.length === 0) throw new HealthImportFileError("A chosen file is empty.");
    if (file.bytes.length > MAX_HEALTH_IMPORT_FILE_BYTES) throw new HealthImportFileError("A chosen file is larger than 8 MB. Export fewer entries at a time.");
    if (isZip(file.bytes)) sheets.push(...readXlsxSheets(file.bytes));
    else sheets.push(readCsvSheet(file.bytes));
  }
  return sheets;
}
