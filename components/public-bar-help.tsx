import { FormsHelp } from "@/components/forms-help";
import styles from "@/components/shared-top-bar.module.css";
import { getFormsHelpContact } from "@/modules/system-admin/platform-settings";

/** The "Help" button in the shared top bar: the Forms help popup under a shorter name. */
export async function PublicBarHelp({ mainSiteHref }: { mainSiteHref?: string } = {}) {
  return <FormsHelp className={`text-button ${styles.helpButton}`} contact={await getFormsHelpContact()} label="Help" labelClassName={styles.helpLabel} mainSiteHref={mainSiteHref} />;
}
