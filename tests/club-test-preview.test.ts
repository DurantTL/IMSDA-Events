import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { SAMPLE_CHURCH_NAME, SAMPLE_CLUB_NAME, withSampleClubChoices } from "@/modules/club-registrations/test-preview";
import { formTemplates } from "@/modules/forms/definition";

const source = (path: string) => readFileSync(path, "utf8");

describe("testing a draft form as a club director", () => {
  it("offers the made-up club and church in the directory questions, and changes no other question", () => {
    const definition = formTemplates.find((template) => template.key === "honors_weekend")!.definition;
    const before = definition.sections.flatMap((section) => section.fields);
    const after = withSampleClubChoices(definition).sections.flatMap((section) => section.fields);
    for (const [index, field] of after.entries()) {
      if (field.optionSource === "CLUBS_DIRECTORY") expect(field.options).toContain(SAMPLE_CLUB_NAME);
      else if (field.optionSource === "CHURCHES_DIRECTORY") expect(field.options).toContain(SAMPLE_CHURCH_NAME);
      else expect(field).toEqual(before[index]);
    }
    expect(after.some((field) => field.optionSource === "CLUBS_DIRECTORY")).toBe(true);
  });

  it("never reads a real club's roster, people or records", () => {
    const code = source("modules/club-registrations/test-preview.ts");
    expect(code).not.toMatch(/clubRosterMember\.|organization\.|clubDirectorGrant|activeRosterFor|healthRecord|\.person\./);
    expect(code).toContain("getRegistrationHonorsCatalog(null, eventId)");
  });

  it("saves no draft and sends no registration", () => {
    const workspace = source("components/club-registration-workspace.tsx");
    expect(workspace).toContain("preview ? Promise.resolve(true) : sender.send(next)");
    const form = source("components/public-registration-form.tsx");
    const stop = form.indexOf("if (club?.previewSubmit)");
    expect(stop).toBeGreaterThan(-1);
    expect(stop).toBeLessThan(form.indexOf("await submitJson("));
  });

  it("is limited to people who can manage the event's forms", () => {
    expect(source("app/(workspace)/registration-builder/club-test/page.tsx")).toContain('permissions.includes("MANAGE_FORMS")');
  });
});
