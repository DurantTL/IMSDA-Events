import { describe, expect, it } from "vitest";
import { dietaryFromResponses } from "@/modules/coordinator-health/domain";
import { answerLabelsFrom, readFoodAnswers, shownDietaryText } from "@/modules/registrations/dietary-answers";
import { buildClubEventRecord } from "@/modules/reporting/club-event-reports";

// Synthetic answers only.

describe("food allergy and diet answers", () => {
  it("reads the allergy text and a pick-any diet list together, allergies first", () => {
    expect(dietaryFromResponses({ dietary_needs: ["Vegan", "Gluten-free"], food_allergies: "Synthetic peanut" }))
      .toBe("Synthetic peanut; Vegan; Gluten-free");
    expect(dietaryFromResponses({ food_allergies: "Synthetic peanut" })).toBe("Synthetic peanut");
    expect(dietaryFromResponses({ dietary_needs: "Synthetic text diet" })).toBe("Synthetic text diet");
  });

  it("leaves out \"None\" parts, keeps an all-\"None\" answer as \"None\", and returns nothing when unanswered", () => {
    expect(dietaryFromResponses({ food_allergies: "None", dietary_needs: ["Vegan"] })).toBe("Vegan");
    expect(dietaryFromResponses({ food_allergies: "no known allergies", dietary_needs: [] })).toBe("None");
    expect(dietaryFromResponses({ food_allergies: " ", dietary_needs: [] })).toBeNull();
  });

  it("does not let a long diet text push out the allergy", () => {
    expect(dietaryFromResponses({ food_allergies: "Synthetic sesame", dietary_needs: "x".repeat(900) })).toMatch(/^Synthetic sesame; x{500}$/);
  });

  it("reads dietary_restrictions alongside dietary_needs", () => {
    expect(dietaryFromResponses({ food_allergies: "None", dietary_restrictions: "Vegan" })).toBe("Vegan");
    expect(dietaryFromResponses({ dietary_needs: ["None"], dietary_restrictions: "Synthetic peanut" })).toBe("Synthetic peanut");
    expect(dietaryFromResponses({ dietary_needs: ["Vegan"], dietary_restrictions: "Synthetic peanut" })).toBe("Vegan; Synthetic peanut");
    expect(dietaryFromResponses({ dietary_needs: "Vegan", dietary_restrictions: "vegan" })).toMatch(/^vegan$/i);
  });

  it("uses the form's choice labels", () => {
    const labels = { dietary_needs: { gf: "Gluten-free", nil_choice: "None" } };
    expect(shownDietaryText(readFoodAnswers({ dietary_needs: ["gf", "nil_choice"] }, { labels }))).toBe("Gluten-free");
    expect(answerLabelsFrom(null)).toEqual({});
  });

  it("marks a club attendee with an allergy or a diet choice, and not one who answered \"None\"", () => {
    const record = buildClubEventRecord({
      organizationId: "org-1", organizationName: "Synthetic Club", sponsoringChurch: null, registrationId: "reg-1",
      confirmationCode: "ABC", status: "CONFIRMED", submittedAt: null, registrationResponses: {},
      attendees: [
        { id: "a", firstName: "Avery", lastName: "Test", responses: { food_allergies: "Synthetic peanut" } },
        { id: "b", firstName: "Blake", lastName: "Test", responses: { dietary_needs: ["Vegan"] } },
        { id: "c", firstName: "Casey", lastName: "Test", responses: { food_allergies: "None", dietary_needs: [] } },
      ],
      amountOwedCents: 0, pricingSnapshot: {}, lateRateLabel: null,
    });
    expect(record.attendees.map((person) => person.hasDietaryNeed)).toEqual([true, true, false]);
  });
});
