/** Sheet layouts for printing club certificates (#2052). The choice lives in the URL; nothing is stored. */
export type CertificateLayout = "1" | "2" | "4";

export const CERTIFICATE_LAYOUTS: readonly { value: CertificateLayout; label: string; perSheet: number }[] = [
  { value: "1", label: "One per page", perSheet: 1 },
  { value: "2", label: "Two per sheet", perSheet: 2 },
  { value: "4", label: "Four per sheet", perSheet: 4 },
];

/** The layout from the query value; anything missing or unknown is one per page. */
export function parseCertificateLayout(value: string | string[] | undefined): CertificateLayout {
  const first = Array.isArray(value) ? value[0] : value;
  return first === "2" || first === "4" ? first : "1";
}

export function certificatesPerSheet(layout: CertificateLayout): number {
  return CERTIFICATE_LAYOUTS.find((entry) => entry.value === layout)?.perSheet ?? 1;
}

/** Splits certificates into printed sheets of the layout's size, keeping their order; the last sheet may be partly empty. */
export function groupIntoPrintSheets<T>(certificates: readonly T[], layout: CertificateLayout): T[][] {
  const size = certificatesPerSheet(layout);
  const sheets: T[][] = [];
  for (let i = 0; i < certificates.length; i += size) sheets.push(certificates.slice(i, i + size));
  return sheets;
}

/** "6 certificates on 3 sheets"; one per page keeps the plain "one per page" wording. */
export function describePrintLayout(count: number, layout: CertificateLayout): string {
  const noun = count === 1 ? "certificate" : "certificates";
  if (layout === "1") return `${count} ${noun}, one per page`;
  const sheets = groupIntoPrintSheets(Array.from({ length: count }), layout).length;
  return `${count} ${noun} on ${sheets} ${sheets === 1 ? "sheet" : "sheets"}`;
}
