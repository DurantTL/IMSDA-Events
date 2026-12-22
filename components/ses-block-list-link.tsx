/** Opens Amazon's own block list in a new tab. Used beside the app's Re-enable buttons. */
export function SesBlockListLink({ href }: { href: string }) {
  return (
    <a className="secondary-button" href={href} rel="noreferrer" target="_blank">
      Open Amazon&apos;s block list (new tab)
    </a>
  );
}
