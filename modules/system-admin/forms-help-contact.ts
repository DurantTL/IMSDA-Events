/**
 * The contact the "Forms help" popup shows (#1445). Pure and client-safe: the server reads the platform setting and
 * passes the result to the component; this file only fills the gaps and builds the tel: link.
 */
/** A field that is not set is null, and the popup leaves that line out: no contact is ever invented. */
export type FormsHelpContact = { email: string | null; phone: string | null };

/**
 * Each field falls back on its own: the email footer contact, else the contact from the organization's branding
 * (#2026, the homepage help contact), else nothing.
 */
export function resolveFormsHelpContact(
  raw: { email?: string | null; phone?: string | null },
  fallback: { email?: string | null; phone?: string | null } = {},
): FormsHelpContact {
  return {
    email: raw.email?.trim() || fallback.email?.trim() || null,
    phone: raw.phone?.trim() || fallback.phone?.trim() || null,
  };
}

/** `tel:+15152231197` from the digits of a phone: 10 digits get +1, 11 digits starting with 1 keep it; anything else keeps its digits. */
export function telHref(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) return `tel:+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `tel:+${digits}`;
  return `tel:${digits ? `+${digits}` : ""}`;
}
