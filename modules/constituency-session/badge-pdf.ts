import QRCode from "qrcode";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { delegateTypeLabels } from "@/modules/constituency-session/shared";
import type { BadgeRow } from "@/modules/constituency-session/badges-domain";

/**
 * The printable badge sheet (#2047, slice 3): US Letter, six badges a page (two across, three down, 4 by 3 inches, thin cut
 * guides). Each badge has the delegate type, the name, the church and area, and a QR code of the badge token for the check-in
 * station. Meant to be deterministic: the creation date is passed in, there are no random ids, and the standard Helvetica fonts are
 * used, so the same input should give the same bytes (a test checks this). The token is made by the caller (`tokenFor`), so this file holds no secret.
 * Text the standard font cannot draw falls back to its plain letter or "?", so an unusual name should not fail the whole sheet.
 */

const PAGE = { width: 612, height: 792 } as const;
const BADGE = { width: 288, height: 216 } as const;
const COLUMNS = 2;
const ROWS = 3;
export const BADGES_PER_PAGE = COLUMNS * ROWS;
const PAD = 14;
const QR_BOX = 100;
const INK = rgb(0.1, 0.12, 0.14);
const MUTED = rgb(0.38, 0.42, 0.45);
const GUIDE = rgb(0.75, 0.78, 0.8);
const BAND = rgb(0, 0.231, 0.361);

function cleaner(font: PDFFont) {
  const allowed = new Set(font.getCharacterSet());
  const fits = (value: string) => [...value].every((character) => allowed.has(character.codePointAt(0)!));
  return (text: string) =>
    [...text.replace(/[\r\n\t]+/g, " ").normalize("NFC")]
      .map((character) => {
        if (allowed.has(character.codePointAt(0)!)) return character;
        if (/^\p{M}$/u.test(character)) return "";
        const plain = character.normalize("NFD").replace(/\p{M}/gu, "");
        return plain && fits(plain) ? plain : "?";
      })
      .join("");
}

/** The largest size from `max` down to `min` at which `text` fits `width`; below `min` the text is cut with "...". */
function fitText(font: PDFFont, text: string, width: number, max: number, min: number): { text: string; size: number } {
  for (let size = max; size >= min; size -= 1) if (font.widthOfTextAtSize(text, size) <= width) return { text, size };
  let cut = text;
  while (cut.length > 1 && font.widthOfTextAtSize(`${cut}...`, min) > width) cut = cut.slice(0, -1);
  return { text: `${cut.trimEnd()}...`, size: min };
}

function wrap(font: PDFFont, text: string, size: number, width: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ").filter(Boolean)) {
    const attempt = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(attempt, size) <= width) {
      line = attempt;
      continue;
    }
    if (line) lines.push(line);
    line = font.widthOfTextAtSize(word, size) <= width ? word : fitText(font, word, width, size, size).text;
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = fitText(font, `${kept[maxLines - 1]} ${lines.slice(maxLines).join(" ")}`, width, size, size).text;
    return kept;
  }
  return lines;
}

/** A QR code as one SVG path of dark runs on a grid, with a two-module quiet zone left around it by the caller's scale. */
function qrPath(text: string): { size: number; path: string } {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: "M" });
  const size = modules.size;
  let path = "";
  for (let row = 0; row < size; row += 1) {
    let col = 0;
    while (col < size) {
      if (!modules.get(row, col)) {
        col += 1;
        continue;
      }
      let end = col;
      while (end < size && modules.get(row, end)) end += 1;
      path += `M${col + 2} ${row + 2}h${end - col}v1h-${end - col}z`;
      col = end;
    }
  }
  return { size: size + 4, path };
}

export async function renderBadgePdf(rows: readonly BadgeRow[], tokenFor: (row: BadgeRow) => string, createdAt: Date): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle("Constituency session badges");
  doc.setCreator("IMSDA Events");
  doc.setProducer("IMSDA Events");
  doc.setCreationDate(createdAt);
  doc.setModificationDate(createdAt);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const clean = cleaner(regular);
  const gridLeft = (PAGE.width - BADGE.width * COLUMNS) / 2;
  const gridTop = PAGE.height - (PAGE.height - BADGE.height * ROWS) / 2;
  const textWidth = BADGE.width - PAD * 2;

  for (let start = 0; start < rows.length; start += BADGES_PER_PAGE) {
    const page = doc.addPage([PAGE.width, PAGE.height]);
    rows.slice(start, start + BADGES_PER_PAGE).forEach((row, index) => {
      const left = gridLeft + (index % COLUMNS) * BADGE.width;
      const top = gridTop - Math.floor(index / COLUMNS) * BADGE.height;
      const bottom = top - BADGE.height;
      page.drawRectangle({ x: left, y: bottom, width: BADGE.width, height: BADGE.height, borderColor: GUIDE, borderWidth: 0.5 });
      page.drawRectangle({ x: left, y: top - 26, width: BADGE.width, height: 26, color: BAND });
      page.drawText(clean(delegateTypeLabels[row.delegateType]).toUpperCase(), { x: left + PAD, y: top - 18, size: 12, font: bold, color: rgb(1, 1, 1) });

      const first = fitText(bold, clean(row.firstName), textWidth, 30, 14);
      const last = fitText(bold, clean(row.lastName), textWidth, 24, 12);
      page.drawText(first.text, { x: left + PAD, y: top - 62, size: first.size, font: bold, color: INK });
      page.drawText(last.text, { x: left + PAD, y: top - 90, size: last.size, font: bold, color: INK });

      const detailWidth = BADGE.width - PAD * 2 - QR_BOX - 8;
      const churchLines = wrap(regular, clean(row.churchName), 11, detailWidth, 4);
      churchLines.forEach((line, lineIndex) => page.drawText(line, { x: left + PAD, y: top - 118 - lineIndex * 13, size: 11, font: regular, color: INK }));
      if (row.area) {
        const area = fitText(regular, clean(row.area), detailWidth, 10, 8);
        page.drawText(area.text, { x: left + PAD, y: bottom + PAD + 2, size: area.size, font: regular, color: MUTED });
      }

      const qr = qrPath(tokenFor(row));
      page.drawSvgPath(qr.path, { x: left + BADGE.width - PAD - QR_BOX, y: bottom + PAD + QR_BOX, scale: QR_BOX / qr.size, color: rgb(0, 0, 0), borderWidth: 0 });
    });
  }
  if (doc.getPageCount() === 0) doc.addPage([PAGE.width, PAGE.height]);
  return doc.save({ useObjectStreams: false });
}
