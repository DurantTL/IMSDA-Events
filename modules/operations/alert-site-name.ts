/**
 * What an operator alert calls this site (#2026): the host of the site's own address (`APP_BASE_URL`), for example
 * "events.example.org". Alerts are sent from the server's configuration, not a page, so they name the site by its address
 * and never by an organization or product. Pure; the caller passes the address.
 */
export function alertSiteName(appBaseUrl: string | null | undefined): string {
  try {
    return new URL(appBaseUrl ?? "").hostname || "This site";
  } catch {
    return "This site";
  }
}
