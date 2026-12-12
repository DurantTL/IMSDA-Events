import { readFormDataWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { AccessDeniedError } from "@/modules/access/authorization";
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
 *
 * This is a plain browser form post, so every outcome is a page, not JSON: someone who is signed out or not allowed is sent
 * to the print page, which sends them to staff sign-in or "no access" and records nothing; an incomplete form goes to the
 * awards page; a failure to make a number goes back with `problem=1`. A cross-origin post is refused outright.
 */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const form = await readFormDataWithLimit(request, 64 * 1024).catch(() => null);
    const parsed = parseClubAwardQuery({ award: text(form?.getAll("award") ?? []), date: text(form?.getAll("date") ?? []), club: text(form?.getAll("club") ?? []) });
    if (!parsed.ok) return redirectTo("/admin/clubs/awards");
    const choices = { layout: parseCertificateLayout(text(form?.getAll("layout") ?? [])), logo: parseCertificateLogo(text(form?.getAll("logo") ?? [])) };
    const back = clubAwardsPrintHref(parsed.input, choices);
    let staff;
    try {
      staff = await requireClubsAdministration();
    } catch (error) {
      if (error instanceof AccessDeniedError) return redirectTo(back);
      throw error;
    }
    let recorded;
    try {
      recorded = await recordClubAwardSheets(staff, parsed.input);
    } catch (error) {
      if (!(error instanceof CertificateRecordError)) throw error;
      return redirectTo(clubAwardsPrintHref(parsed.input, choices, "problem"));
    }
    return redirectTo(recorded ? clubAwardsPrintHref(parsed.input, choices, "printed") : back);
  } catch (error) {
    return userAdminApiError(error, "Recording club award certificates");
  }
}

export const POST = withRequestContext(postHandler);
