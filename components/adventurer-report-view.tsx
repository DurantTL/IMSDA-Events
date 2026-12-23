import type { AdventurerReview } from "@/modules/adventurer-reports/area-review";
import type { RegistrationFormDefinition } from "@/modules/forms/definition";
import { labelAnswers } from "@/modules/information-forms/responses";

/** A submitted Adventurer report's answers, read only. */
export function AdventurerReportAnswers({ definition, answers }: { definition: RegistrationFormDefinition; answers: Record<string, unknown> }) {
  return (
    <dl className="public-manage-card">
      {labelAnswers(definition, answers).map((answer) => (
        <div key={answer.key}>
          <dt><strong>{answer.label}</strong></dt>
          <dd translate="no">{Array.isArray(answer.value) ? answer.value.join(", ") : String(answer.value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The Area Coordinator's decision. The reviewer's name is only ever passed for staff. */
export function AdventurerReviewResult({ review }: { review: AdventurerReview }) {
  return (
    <div className="public-manage-card" data-adventurer-review={review.outcome}>
      <p><strong>{review.outcome === "OK" ? "OK" : "Returned"}</strong> by {review.reviewedByName ?? "the Area Coordinator"}, {review.reviewedOnLabel}</p>
      {review.note && <p translate="no">{review.note}</p>}
    </div>
  );
}
