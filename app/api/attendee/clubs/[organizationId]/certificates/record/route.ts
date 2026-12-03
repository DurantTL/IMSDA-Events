import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireRosterAccess } from "@/modules/club-rosters/access";
import { rosterApiError } from "@/modules/club-rosters/api-errors";
import { certificateActor } from "@/modules/club-certificates/actor";
import { parseCertificateItems } from "@/modules/club-certificates/domain";
import { parseCertificateLayout } from "@/modules/club-certificates/layout";
import { parseCertificateLogo } from "@/modules/club-certificates/logo";
import { clubCertificatesPrintHref } from "@/modules/club-certificates/print-links";
import { CertificateRecordError, recordCertificateSheets } from "@/modules/club-certificates/repository";
import { withRequestContext } from "@/lib/request-context";

const text = (values: FormDataEntryValue[]) => values.filter((value): value is string => typeof value === "string");

/**
 * The club's director or deputy records the certificates the print page previewed (#2052): the "Record and print" button.
 * Each picked completion is re-checked against the club's current completions, then gets its verification number (or keeps
 * the one it has, so a second press records nothing new). Then back to the print page with the layout and logo kept, which
 * opens the print window once. Same gate as the certificates page. Audited.
 */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const access = await requireRosterAccess(organizationId, new Date(), "editProfile");
    const form = await request.formData().catch(() => null);
    const items = parseCertificateItems(text(form?.getAll("items") ?? []));
    const choices = { layout: parseCertificateLayout(text(form?.getAll("layout") ?? [])), logo: parseCertificateLogo(text(form?.getAll("logo") ?? [])) };
    let recorded;
    try {
      recorded = await recordCertificateSheets(organizationId, access.capabilities, items, certificateActor(access.actor));
    } catch (error) {
      if (!(error instanceof CertificateRecordError)) throw error;
      return new Response(null, { status: 303, headers: { location: clubCertificatesPrintHref(organizationId, items, choices, "problem"), "cache-control": "no-store" } });
    }
    if (!recorded) return Response.json({ error: "NOT_FOUND", message: "Certificates could not be found." }, { status: 404 });
    return new Response(null, { status: 303, headers: { location: clubCertificatesPrintHref(organizationId, items, choices, "printed"), "cache-control": "no-store" } });
  } catch (error) {
    return rosterApiError(error, "Recording certificates");
  }
}

export const POST = withRequestContext(postHandler);
