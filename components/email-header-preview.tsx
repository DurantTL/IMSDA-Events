import { emailHeaderSubline } from "@/modules/communications/email-layout-domain";
import styles from "@/components/email-header-preview.module.css";

function shown(name: string, blankName: string) {
  return name.replace(/\s+/g, " ").trim() || blankName;
}

function HeaderBar({ label, name, blankName, subline }: { label: string; name: string; blankName: string; subline: string | null }) {
  return (
    <figure className={styles.sample}>
      <figcaption className={styles.caption}>{label}</figcaption>
      <div className={styles.bar}>
        <span aria-hidden="true" className={styles.mark}>i</span>
        <span className={styles.words}>
          <span className={styles.name}>{shown(name, blankName)}</span>
          {subline ? <span className={styles.subline}>{subline}</span> : null}
        </span>
      </div>
    </figure>
  );
}

/**
 * The email header as it will look, redrawn on every keystroke from the two name fields (#1443). Client-side only:
 * nothing is saved or sent. The names are React text, so they are escaped like any other value.
 */
export function EmailHeaderPreview({ eventName, clubName, organizationName, regionLine }: {
  eventName: string;
  clubName: string;
  /** The organization name and region line being edited, so the second line is the one the email will show. */
  organizationName: string;
  regionLine: string;
}) {
  const org = organizationName.replace(/\s+/g, " ").trim();
  const region = regionLine.replace(/\s+/g, " ").trim();
  return (
    <div aria-label="Email header preview" className={styles.preview} role="group">
      <HeaderBar blankName={org} label="Event and general emails" name={eventName} subline={emailHeaderSubline(shown(eventName, org), { organizationName: org, regionLine: region || null })} />
      <HeaderBar blankName={org} label="Club emails" name={clubName} subline={emailHeaderSubline(shown(clubName, org), { organizationName: org, regionLine: region || null })} />
    </div>
  );
}
