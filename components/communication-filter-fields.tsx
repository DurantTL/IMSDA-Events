import { TIMELINE_DELIVERY_FILTERS, type TimelineFilters } from "@/modules/communications/timeline-domain";
import styles from "@/components/communication-filter-fields.module.css";

/**
 * The type, delivery and date filters of a communication history (#179). With `onChange` the fields are controlled and
 * apply as chosen; without it they are plain form fields named like the query values.
 */
export function CommunicationFilterFields({
  types,
  values,
  onChange,
}: {
  types: readonly { key: string; label: string }[];
  values: TimelineFilters;
  onChange?: (next: TimelineFilters) => void;
}) {
  const field = (name: keyof TimelineFilters) => (onChange
    ? { name, value: values[name], onChange: (event: { currentTarget: { value: string } }) => onChange({ ...values, [name]: event.currentTarget.value }) }
    : { name, defaultValue: values[name] });
  return (
    <div className={styles.fields}>
      <label>
        <span>Message type</span>
        <select {...field("type")}>
          <option value="">All types</option>
          {types.map((type) => <option key={type.key} value={type.key}>{type.label}</option>)}
        </select>
      </label>
      <label>
        <span>Delivery</span>
        <select {...field("delivery")}>
          <option value="">Any delivery</option>
          {TIMELINE_DELIVERY_FILTERS.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </select>
      </label>
      <label>
        <span>Created from</span>
        <input type="date" {...field("since")} />
      </label>
      <label>
        <span>Created through</span>
        <input type="date" {...field("until")} />
      </label>
    </div>
  );
}
