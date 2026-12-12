import { describe, expect, it } from "vitest";
import { buildRegistrationPdfModel } from "@/modules/registration-pdf/model";
import { renderRegistrationPdf } from "@/modules/registration-pdf/render";
import { springCamporeeSource } from "./support/registration-pdf-fixture";

describe("registration PDF with characters the standard font cannot draw", () => {
  it("renders a roster whose answers hold an emoji or a letter outside Latin-1", async () => {
    const source = springCamporeeSource();
    const attendees = source.attendees.map((attendee, index) => ({
      ...attendee,
      name: index === 0 ? `${attendee.name} \u{1F600}` : `${attendee.name} ā`,
      responses: Object.fromEntries(Object.entries(attendee.responses).map(([key, value]) => [key, typeof value === "string" ? `${value} ✓ \u{1F44D}` : value])),
    }));
    const model = buildRegistrationPdfModel({ ...source, attendees, registrantName: "Andréa Ayala \u{1F600}" });
    const bytes = await renderRegistrationPdf({ model, updated: false, generatedAt: new Date("2027-03-02T18:00:00.000Z"), timezone: "America/Chicago", productName: "IMAdventist" });
    expect(bytes.byteLength).toBeGreaterThan(500);
  });
});

describe("name with a loose accent mark", () => {
  it("keeps the letter and drops the mark instead of printing a question mark", async () => {
    const { PDFDocument, StandardFonts } = await import("pdf-lib");
    const { Writer } = await import("@/modules/invoices/invoice-pdf");
    const doc = await PDFDocument.create();
    const writer = new Writer(doc, await doc.embedFont(StandardFonts.Helvetica), await doc.embedFont(StandardFonts.HelveticaBold));
    expect(writer.clean("ASHLEY PEN̈A")).toBe("ASHLEY PENA");
    expect(writer.clean("PEÑA café")).toBe("PEÑA café");
    expect(writer.clean("ā \u{1F600}")).toBe("a ?");
  });
});
