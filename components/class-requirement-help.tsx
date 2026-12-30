import { CircleHelp } from "lucide-react";
import styles from "@/components/class-requirement-help.module.css";

/** A requirement this short is read at a glance, so the class cards keep it on the card. */
export const isLongRequirement = (text: string) => text.length > 80 || text.includes("\n");

/** What a class asks for, behind a help icon: the full text opens in place, with its line breaks. */
export function ClassRequirementHelp({ className, showName = false, text }: { className: string; showName?: boolean; text: string }) {
  return (
    <details className={styles.help}>
      <summary>
        <CircleHelp aria-hidden="true" size={18} />
        <span>What to bring<span className={showName ? undefined : "sr-only"}> for <span translate="no">{className}</span></span></span>
      </summary>
      <p>{text}</p>
    </details>
  );
}
