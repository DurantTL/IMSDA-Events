import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { parseClubAwardQuery } from "@/modules/club-certificates/club-award-domain";
import { recordClubAwardSheets } from "@/modules/club-certificates/club-award-repository";
import { parseCertificateLayout } from "@/modules/club-certificates/layout";
import { parseCertificateLogo } from "@/modules/club-certificates/logo";
import { clubAwardsPrintHref } from "@/modules/club-certificates/print-links";
import { CertificateRecordError } from "@/modules/club-certificates/repository";
import { requireClubsAdministration } from "@/modules/organizations/access";
import { userAdminApiError } from "@/modules/system-admin/user-admin-api";
import { withRequestContext } from "@/lib/request-context";

const text = (values: FormDataEntryValue[]) => values.filter((value): value is string => typeof value === "string");
const redirectTo = (location: string) => new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });

/**
 * A system administrator or active Clubs Administrator records the club award certificates the print page previewed (#2052):
 * the "Record and print" button. Each picked active conference club gets its verification number (or keeps the one it has
 * for the same award and date, so a second press records nothing new). Then back to the print page with the layout and logo
 * kept, which opens the print window once. Audited.
 */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const staff = await requireClubsAdministration();
    const form = await request.formData().catch(() => null);
    const parsed = parseClubAwardQuery({ award: text(form?.getAll("award") ?? []), date: text(form?.getAll("date") ?? []), club: text(form?.getAll("club") ?? []) });
    if (!parsed.ok) return redirectTo("/admin/clubs/awards");
    const choices = { layout: parseCertificateLayout(text(form?.getAll("layout") ?? [])), logo: parseCertificateLogo(text(form?.getAll("logo") ?? [])) };
    let recorded;
    try {
      recorded = await recordClubAwardSheets(staff, parsed.input);
    } catch (error) {
      if (!(error instanceof CertificateRecordError)) throw error;
      return redirectTo(clubAwardsPrintHref(parsed.input, choices, "problem"));
    }
    if (!recorded) return Response.json({ error: "NOT_FOUND", message: "Certificates could not be found." }, { status: 404 });
    return redirectTo(clubAwardsPrintHref(parsed.input, choices, "printed"));
  } catch (error) {
    return userAdminApiError(error, "Recording club award certificates");
  }
}

export const POST = withRequestContext(postHandler);
