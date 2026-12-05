import Link from "next/link";
import styles from "./club-dues.module.css";

type Section = "ledger" | "dues" | "summary";

/** The links between the club ledger's pages (#1693): the ledger, the dues, and the year-end summary. */
export function ClubLedgerNav({ organizationId, current }: { organizationId: string; current: Section }) {
  const base = `/account/clubs/${organizationId}/ledger`;
  const links: Array<[Section, string, string]> = [["ledger", base, "Ledger"], ["dues", `/account/clubs/${organizationId}/ledger/dues`, "Dues"], ["summary", `/account/clubs/${organizationId}/ledger/summary`, "Year-end summary"]];
  return (
    <nav aria-label="Club ledger pages" className={styles.nav}>
      {links.map(([section, href, label]) => (
        <Link aria-current={section === current ? "page" : undefined} className={styles.navLink} href={href} key={section}>{label}</Link>
      ))}
    </nav>
  );
}
