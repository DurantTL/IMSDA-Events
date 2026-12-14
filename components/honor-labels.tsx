import styles from "@/components/honor-labels.module.css";
import { approvalLabel, hasPatch, honorKindLabel, OPTIONAL_PATCH_NOTE, type HonorKindValue } from "@/modules/honors/honor-labels";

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

/** "Regional" or "Custom" and the line saying the conference can't order its patch. Nothing for a standard honor. */
export function HonorKindNote({ kind }: { kind: HonorKindValue | null | undefined }) {
  const label = honorKindLabel(kind);
  if (!label) return null;
  return (
    <span className={styles.tags} data-honor-kind={kind}>
      <span className={styles.authority}>{label.short}</span>
      <span className={styles.note}><span className="sr-only">, </span>{label.note}</span>
    </span>
  );
}

/**
 * Every label together, for a catalog row, a picker option or an honor page. Nothing at all when none applies. A regional
 * or custom honor shows its own note in place of "Optional, no AdventSource patch", since it never has a patch to order.
 */
export function HonorLabels({ approvalAuthority, catalogNumber, kind }: { approvalAuthority?: string | null; catalogNumber?: string | null; kind?: HonorKindValue | null }) {
  const own = honorKindLabel(kind);
  if (!approvalLabel(approvalAuthority) && !own && hasPatch(catalogNumber) !== false) return null;
  return (
    <span className={styles.tags}>
      <HonorApprovalLabel approvalAuthority={approvalAuthority} />
      {own ? <HonorKindNote kind={kind} /> : <HonorPatchNote catalogNumber={catalogNumber} />}
    </span>
  );
}
