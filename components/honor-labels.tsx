import styles from "@/components/honor-labels.module.css";
import { approvalLabel, hasPatch, OPTIONAL_PATCH_NOTE } from "@/modules/honors/honor-labels";

/** "GC" or "NAD" (the division's short name for another), spelled out for a screen reader. Nothing when unset (#2134). */
export function HonorApprovalLabel({ approvalAuthority }: { approvalAuthority: string | null | undefined }) {
  const label = approvalLabel(approvalAuthority);
  if (!label) return null;
  return (
    <span className={styles.authority} data-honor-approval={label.short}>
      <span aria-hidden="true">{label.short}</span>
      <span className="sr-only">, {label.spoken.charAt(0).toLowerCase() + label.spoken.slice(1)}</span>
    </span>
  );
}

/** "Optional, no AdventSource patch" when the honor has no catalog number. Nothing when it has one or it was not loaded. */
export function HonorPatchNote({ catalogNumber }: { catalogNumber: string | null | undefined }) {
  if (hasPatch(catalogNumber) !== false) return null;
  return <span className={styles.note} data-honor-optional=""><span className="sr-only">, </span>{OPTIONAL_PATCH_NOTE}</span>;
}

/** Both labels together, for a catalog row, a picker option or an honor page. Nothing at all when neither applies. */
export function HonorLabels({ approvalAuthority, catalogNumber }: { approvalAuthority?: string | null; catalogNumber?: string | null }) {
  if (!approvalLabel(approvalAuthority) && hasPatch(catalogNumber) !== false) return null;
  return (
    <span className={styles.tags}>
      <HonorApprovalLabel approvalAuthority={approvalAuthority} />
      <HonorPatchNote catalogNumber={catalogNumber} />
    </span>
  );
}
