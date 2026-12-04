import { Mail } from "lucide-react";
import { brandingContactLink, type Branding } from "@/modules/system-admin/branding-domain";

/**
 * "Contact <short name>" from Platform settings (#2026): a mail link to the general help address, else a link to the
 * organization's website, and nothing when neither is set. The page loads the branding and hands it in.
 */
export function BrandContactLink({ branding, className }: { branding: Branding; className?: string }) {
  const contact = brandingContactLink(branding);
  if (!contact) return null;
  return (
    <a className={className} href={contact.href} rel="noreferrer">
      <Mail size={16} aria-hidden="true" /> {contact.label}
    </a>
  );
}
