import { inflateRawSync } from "node:zlib";

/**
 * A deliberately small, bounded .xlsx reader (a ZIP central directory, shared
 * strings, plain cells), so a hostile upload cannot expand without limit. It
 * reads cell values only: formulas, macros, links and images are ignored.
 * Everything happens in memory; nothing is written or logged.
 */

export const XLSX_MAX_ROWS = 3_000;
const MAX_ZIP_ENTRIES = 200;
const MAX_ENTRY_BYTES = 15_000_000;
const MAX_CELLS_PER_ROW = 300;
const MAX_TOTAL_INFLATED_BYTES = 80_000_000;
const MAX_WORKBOOK_PART_CHARS = 200_000;

export const XLSX_TRUNCATED_MESSAGE = "That Excel file looks cut off or damaged.";

export type XlsxReadOptions = {
  /** How many files the workbook may hold; a sheet full of pictures holds hundreds. Only the parts read are unpacked. */
  maxEntries?: number;
  /** Note which rows are hidden. Row positions match the matrix only when `maxRows` is also set, which drops blank rows as it reads. */
  hiddenRows?: boolean;
  /** Also read each tab's name (the workbook parts are otherwise left alone). */
  tabNames?: boolean;
  /** Refuse a workbook with more tabs than this, before any tab is parsed. */
  maxSheets?: number;
  /** Cut every cell to this many characters as it is read. */
  maxCellLength?: number;
  /** Stop reading (with `XlsxSizeError`) past these, so an oversized workbook is never built in full. */
  maxRows?: number;
  maxColumns?: number;
  maxTotalCells?: number;
  /** A smaller ceiling on everything inflated from the file. */
  maxTotalBytes?: number;
};

type SheetLimits = { maxLength: number; maxRows: number; maxColumns: number; cellsLeft: number };

export class XlsxReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XlsxReadError";
  }
}

// ---------------------------------------------------------------------------
// ZIP / XLSX

type ZipEntry = { name: string; method: number; compressedSize: number; uncompressedSize: number; offset: number };

function listZip(bytes: Buffer, maxEntries: number): ZipEntry[] {
  // The end-of-central-directory record is in the last 64 KiB + 22 bytes.
  const searchFrom = Math.max(0, bytes.length - 65_557);
  let end = -1;
  for (let index = bytes.length - 22; index >= searchFrom; index -= 1) {
    if (bytes.readUInt32LE(index) === 0x06054b50) {
      end = index;
      break;
    }
  }
  if (end < 0) throw new XlsxReadError("That Excel file could not be read.");
  const count = bytes.readUInt16LE(end + 10);
  let cursor = bytes.readUInt32LE(end + 16);
  if (count > maxEntries) throw new XlsxReadError("That Excel file could not be read.");
  const entries: ZipEntry[] = [];
  for (let item = 0; item < count; item += 1) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== 0x02014b50) throw new XlsxReadError("That Excel file could not be read.");
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    entries.push({
      method: bytes.readUInt16LE(cursor + 10),
      compressedSize: bytes.readUInt32LE(cursor + 20),
      uncompressedSize: bytes.readUInt32LE(cursor + 24),
      offset: bytes.readUInt32LE(cursor + 42),
      name: bytes.toString("utf8", cursor + 46, cursor + 46 + nameLength),
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readZipEntry(bytes: Buffer, entry: ZipEntry, budget: { left: number }): string {
  if (entry.uncompressedSize > MAX_ENTRY_BYTES) throw new XlsxSizeError("That Excel file is too large to read.");
  const at = entry.offset;
  if (at + 30 > bytes.length || bytes.readUInt32LE(at) !== 0x04034b50) throw new XlsxReadError("That Excel file could not be read.");
  const start = at + 30 + bytes.readUInt16LE(at + 26) + bytes.readUInt16LE(at + 28);
  const raw = bytes.subarray(start, start + entry.compressedSize);
  let data: Buffer;
  if (entry.method === 0) data = raw;
  else if (entry.method === 8) {
    try {
      data = inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES });
    } catch {
      throw new XlsxReadError("That Excel file could not be read.");
    }
  } else throw new XlsxReadError("That Excel file could not be read.");
  budget.left -= data.length;
  if (budget.left < 0) throw new XlsxSizeError("That Excel file is too large to read.");
  return data.toString("utf8");
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeXml(value: string) {
  return value
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity: string) => {
      if (entity.startsWith("#x") || entity.startsWith("#X")) return safeCodePoint(parseInt(entity.slice(2), 16), match);
      if (entity.startsWith("#")) return safeCodePoint(parseInt(entity.slice(1), 10), match);
      return XML_ENTITIES[entity.toLowerCase()] ?? match;
    });
}

function safeCodePoint(code: number, fallback: string) {
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : fallback;
}

const TRUNCATED = XLSX_TRUNCATED_MESSAGE;

/** The workbook is larger than this reader, or its caller, will take. */
export class XlsxSizeError extends XlsxReadError {}

type Tag = { start: number; openEnd: number; selfClosing: boolean };

/**
 * The next `<name ...>` element start at or after `from`, found with indexOf only so a hostile sheet cannot make the
 * scan quadratic. `openEnd` is the index just past the start tag's `>`. Null when there is none (or it is cut off).
 */
function nextTag(xml: string, name: string, from: number): Tag | null {
  let at = from;
  for (;;) {
    const start = xml.indexOf(`<${name}`, at);
    if (start < 0) return null;
    const after = xml.charCodeAt(start + name.length + 1);
    // Whitespace, ">" or "/" ends the name: "<c" is not "<cols", "<t" is not "<tr".
    if (after === 32 || after === 9 || after === 10 || after === 13 || after === 62 || after === 47) {
      const close = xml.indexOf(">", start);
      if (close < 0) throw new XlsxReadError(TRUNCATED);
      return { start, openEnd: close + 1, selfClosing: xml.charCodeAt(close - 1) === 47 };
    }
    at = start + 1;
  }
}

/** Each element's inner text, in order, linear in the input. A cut-off element ends the scan. */
function* elements(xml: string, name: string): Generator<{ inner: string; attributes: string }> {
  let cursor = 0;
  const closer = `</${name}>`;
  for (;;) {
    const tag = nextTag(xml, name, cursor);
    if (!tag) return;
    const attributes = xml.slice(tag.start + name.length + 1, tag.openEnd - 1);
    if (tag.selfClosing) {
      yield { inner: "", attributes };
      cursor = tag.openEnd;
      continue;
    }
    const end = xml.indexOf(closer, tag.openEnd);
    // A start tag with no end tag means the file is cut off. Refusing it beats importing the cells before the cut.
    if (end < 0) throw new XlsxReadError(TRUNCATED);
    yield { inner: xml.slice(tag.openEnd, end), attributes };
    cursor = end + closer.length;
  }
}

/** Concatenated text of every `<t>` in a fragment (a shared string or inline string; rich-text runs join). */
function textOf(fragment: string) {
  let out = "";
  for (const part of elements(withoutPhonetic(fragment), "t")) out += decodeXml(part.inner);
  return out;
}

/** Drops `<rPh>` runs: the phonetic guide text (furigana) is not part of the cell's value. Linear, indexOf only. */
function withoutPhonetic(fragment: string) {
  if (!fragment.includes("<rPh")) return fragment;
  let out = "";
  let cursor = 0;
  for (;;) {
    const tag = nextTag(fragment, "rPh", cursor);
    if (!tag) return out + fragment.slice(cursor);
    out += fragment.slice(cursor, tag.start);
    if (tag.selfClosing) {
      cursor = tag.openEnd;
      continue;
    }
    const end = fragment.indexOf("</rPh>", tag.openEnd);
    if (end < 0) throw new XlsxReadError(TRUNCATED);
    cursor = end + "</rPh>".length;
  }
}

function sharedStringsOf(xml: string | null, maxLength: number): string[] {
  if (!xml) return [];
  const strings: string[] = [];
  for (const item of elements(xml, "si")) {
    strings.push(textOf(item.inner).slice(0, maxLength));
    if (strings.length > 200_000) throw new XlsxSizeError("That Excel file is too large to read.");
  }
  return strings;
}

function columnIndex(reference: string) {
  const letters = /^[A-Z]+/.exec(reference.toUpperCase())?.[0] ?? "";
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

function attribute(attributes: string, name: string) {
  const marker = ` ${name}="`;
  const at = attributes.indexOf(marker);
  if (at < 0) return undefined;
  const start = at + marker.length;
  const end = attributes.indexOf('"', start);
  return end < 0 ? undefined : attributes.slice(start, end);
}

function matrixFromSheetXml(xml: string, shared: string[], limits: SheetLimits, hidden?: Set<number>): string[][] {
  const { maxLength } = limits;
  const matrix: string[][] = [];
  for (const rowElement of elements(xml, "row")) {
    if (matrix.length > XLSX_MAX_ROWS + 1) throw new XlsxSizeError(`A sheet has more than ${XLSX_MAX_ROWS.toLocaleString("en-US")} rows. Export fewer entries at a time.`);
    const row: string[] = [];
    let next = 0;
    let cells = 0;
    for (const cell of elements(rowElement.inner, "c")) {
      cells += 1;
      // A caller with a wider limit raises this; a narrower one never lowers it, so styled empty cells stay harmless.
      if (cells > (limits.maxColumns === Number.MAX_SAFE_INTEGER ? MAX_CELLS_PER_ROW : Math.max(MAX_CELLS_PER_ROW, limits.maxColumns))) throw new XlsxSizeError("A sheet has too many columns to read.");
      const reference = attribute(cell.attributes, "r");
      const index = reference ? columnIndex(reference) : next;
      // The position moves on even for a cell that is skipped below: a cell without a reference takes the next column.
      next = index + 1;
      // The health import drops cells past the last column; a caller with its own limit is told instead.
      if (index < 0 || (index >= MAX_CELLS_PER_ROW && limits.maxColumns === Number.MAX_SAFE_INTEGER)) continue;
      const type = attribute(cell.attributes, "t") ?? "n";
      let value = "";
      if (type === "inlineStr") value = textOf(cell.inner);
      else {
        const v = elements(cell.inner, "v").next().value;
        if (v) {
          if (type === "s") value = shared[Number(v.inner)] ?? "";
          else if (type === "b") value = v.inner.trim() === "1" ? "TRUE" : "FALSE";
          else value = decodeXml(v.inner);
        }
      }
      if (index >= limits.maxColumns) {
        // An empty formatted cell far to the right is nothing; a value there is too much.
        if (value.trim() === "") continue;
        throw new XlsxSizeError("A sheet has too many columns to read.");
      }
      if (value === "" && limits.maxColumns !== Number.MAX_SAFE_INTEGER) continue;
      while (row.length < index) row.push("");
      row[index] = value.length > maxLength ? value.slice(0, maxLength) : value;
    }
    if (limits.maxRows !== Number.MAX_SAFE_INTEGER) {
      // Only rows that say something are kept and counted, so blank formatted rows cost nothing.
      if (!row.some((cell) => cell && cell.trim() !== "")) continue;
      limits.cellsLeft -= row.length;
      if (matrix.length >= limits.maxRows || limits.cellsLeft < 0) throw new XlsxSizeError("That Excel file is too large to read.");
    }
    if (hidden && ["1", "true"].includes(attribute(rowElement.attributes, "hidden") ?? "")) hidden.add(matrix.length);
    matrix.push(row);
  }
  return matrix.filter((row) => row.some((cell) => cell.trim() !== ""));
}

/** The tab name of each worksheet file, through the workbook's relationship ids. A missing piece just leaves the name out. */
function tabNamesByPath(workbook: string, relationships: string) {
  const targets = new Map<string, string>();
  for (const match of relationships.matchAll(/<Relationship\b[^>]{0,500}>/g)) {
    const attributes = match[0].slice("<Relationship".length);
    const id = attribute(attributes, "Id");
    const target = attribute(attributes, "Target");
    if (id && target) targets.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  }
  const names = new Map<string, string>();
  for (const match of workbook.matchAll(/<sheet\b[^>]{0,500}>/g)) {
    const attributes = match[0].slice("<sheet".length);
    const path = targets.get(attribute(attributes, "r:id") ?? "");
    const name = attribute(attributes, "name");
    if (path && name) names.set(path, decodeXml(name));
  }
  return names;
}

/** Whether the workbook counts its dates from 1904 (an older Mac setting) rather than 1900. */
export function xlsxUses1904Dates(bytes: Uint8Array): boolean {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entry = listZip(buffer, MAX_ZIP_ENTRIES).find((item) => item.name === "xl/workbook.xml");
  if (!entry) return false;
  return /<(?:\w{1,20}:)?workbookPr\b[^>]{0,500}\bdate1904\s*=\s*["'](?:1|true)["']/.test(readZipEntry(buffer, entry, { left: 2_000_000 }));
}

/** Each worksheet as its tab name and raw cells; rows with nothing in them are dropped. */
export function readXlsxMatrices(bytes: Uint8Array, options: XlsxReadOptions = {}): Array<{ name: string; matrix: string[][]; hidden: Set<number> }> {
  const maxLength = options.maxCellLength ?? Number.MAX_SAFE_INTEGER;
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = listZip(buffer, options.maxEntries ?? MAX_ZIP_ENTRIES);
  const budget = { left: Math.min(options.maxTotalBytes ?? MAX_TOTAL_INFLATED_BYTES, MAX_TOTAL_INFLATED_BYTES) };
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const read = (name: string) => {
    const entry = byName.get(name);
    return entry ? readZipEntry(buffer, entry, budget) : null;
  };
  if (!byName.has("xl/workbook.xml")) throw new XlsxReadError("That file isn't an Excel workbook.");
    const sheetPaths = entries.map((entry) => entry.name).filter((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  if (sheetPaths.length === 0) throw new XlsxReadError("That Excel file has no sheets.");
  if (options.maxSheets && sheetPaths.length > options.maxSheets) throw new XlsxReadError(`That workbook has more than ${options.maxSheets} tabs.`);
  const shared = sharedStringsOf(read("xl/sharedStrings.xml"), maxLength);
  const limits: SheetLimits = {
    maxLength,
    maxRows: options.maxRows ?? Number.MAX_SAFE_INTEGER,
    maxColumns: options.maxColumns ?? Number.MAX_SAFE_INTEGER,
    cellsLeft: options.maxTotalCells ?? Number.MAX_SAFE_INTEGER,
  };
  const part = (name: string) => {
    const text = read(name) ?? "";
    return text.length > MAX_WORKBOOK_PART_CHARS ? "" : text;
  };
  const tabNames = options.tabNames ? tabNamesByPath(part("xl/workbook.xml"), part("xl/_rels/workbook.xml.rels")) : new Map<string, string>();
  return sheetPaths.map((path, index) => {
    const hidden = new Set<number>();
    return { name: tabNames.get(path) ?? `Sheet ${index + 1}`, matrix: matrixFromSheetXml(read(path) ?? "", shared, limits, options.hiddenRows ? hidden : undefined), hidden };
  });
}
