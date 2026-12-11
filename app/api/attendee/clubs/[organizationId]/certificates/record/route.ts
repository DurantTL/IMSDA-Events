import { readFormDataWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { RosterAccessError, requireRosterAccess } from "@/modules/club-rosters/access";
import { rosterApiError } from "@/modules/club-rosters/api-errors";
import { certificateActor } from "@/modules/club-certificates/actor";
import { parseCertificateItems } from "@/modules/club-certificates/domain";
import { parseCertificateLayout } from "@/modules/club-certificates/layout";
import { parseCertificateLogo } from "@/modules/club-certificates/logo";
import { clubCertificatesPrintHref } from "@/modules/club-certificates/print-links";
import { CertificateRecordError, recordCertificateSheets } from "@/modules/club-certificates/repository";
import { withRequestContext } from "@/lib/request-context";

const text = (values: FormDataEntryValue[]) => values.filter((value): value is string => typeof value === "string");
const redirectTo = (location: string) => new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });

/**
 * The club's director or deputy records the certificates the print page previewed (#2052): the "Record and print" button.
 * Each picked completion is re-checked against the club's current completions, then gets its verification number (or keeps
 * the one it has, so a second press records nothing new). Then back to the print page with the layout and logo kept, which
 * opens the print window once. Same gate as the certificates page. Audited.
 *
 * This is a plain browser form post, so every outcome is a page, not JSON: someone who is signed out, not allowed, or on a
 * club with the module off is sent back to the print page, which shows its own sign-in or "not available" page and records
 * nothing; a failure to make a number goes back with `problem=1`. A cross-origin post is refused outright.
 */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const form = await readFormDataWithLimit(request, 64 * 1024).catch(() => null);
    const items = parseCertificateItems(text(form?.getAll("items") ?? []));
    const choices = { layout: parseCertificateLayout(text(form?.getAll("layout") ?? [])), logo: parseCertificateLogo(text(form?.getAll("logo") ?? [])) };
    const back = clubCertificatesPrintHref(organizationId, items, choices);
    let access;
    try {
      access = await requireRosterAccess(organizationId, new Date(), "editProfile");
    } catch (error) {
      if (error instanceof RosterAccessError) return redirectTo(back);
      throw error;
    }
    let recorded;
    try {
      recorded = await recordCertificateSheets(organizationId, access.capabilities, items, certificateActor(access.actor));
    } catch (error) {
      if (!(error instanceof CertificateRecordError)) throw error;
      return redirectTo(clubCertificatesPrintHref(organizationId, items, choices, "problem"));
    }
    return redirectTo(recorded ? clubCertificatesPrintHref(organizationId, items, choices, "printed") : back);
  } catch (error) {
    return rosterApiError(error, "Recording certificates");
  }
}

export const POST = withRequestContext(postHandler);
