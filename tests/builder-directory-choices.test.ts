import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { addField, updateField } from "@/components/club-form-builder-state";
import { RegistrationBuilderWorkspace } from "@/components/registration-builder-workspace";
import { formTemplates, type RegistrationFormDefinition, type RegistrationFormField } from "@/modules/forms/definition";

/** A single-choice question whose source was just ticked: the typed placeholders are still on it. */
function markupFor(source: RegistrationFormField["optionSource"], schools: string[]) {
  const definition = structuredClone(formTemplates[0].definition) as RegistrationFormDefinition;
  definition.sections[0]!.fields.push({ id: "synthetic_school", key: "synthetic_school", label: "Synthetic school", helpText: "", type: "RADIO", scope: "REGISTRATION", required: false, options: ["Option one", "Option two"], optionSource: source });
  const version = { id: "v1", versionNumber: 1, status: "DRAFT", definition, publishedAt: null, createdAt: "2028-08-01T00:00:00.000Z", updatedAt: "2028-08-01T00:00:00.000Z", createdBy: "Synthetic Staff", testSubmissionCount: 0, choiceUsage: {}, testSubmissions: [] };
  return renderToStaticMarkup(createElement(RegistrationBuilderWorkspace, {
    eventId: "event-1", eventSlug: "synthetic", eventName: "Synthetic Event", templates: [],
    directory: { clubs: ["Synthetic Club"], churches: ["Synthetic Church"], schools },
    initialForms: [{ id: "form-1", eventId: "event-1", name: "Synthetic", slug: "synthetic", status: "DRAFT", createdAt: version.createdAt, updatedAt: version.updatedAt, createdBy: "Synthetic Staff", activeVersion: version, versions: [version] }],
  } as never));
}

describe("directory-sourced choices in the builder", () => {
  it.each([
    ["CLUBS_DIRECTORY", "Synthetic Club"],
    ["CHURCHES_DIRECTORY", "Synthetic Church"],
    ["SCHOOLS_DIRECTORY", "Synthetic Academy"],
  ] as const)("shows the live %s names, not the typed placeholders", (source, name) => {
    const markup = markupFor(source, ["Synthetic Academy"]);
    expect(markup).toContain(name);
    expect(markup).not.toContain("Option one");
  });

  it("offers only Not listed when the directory has none", () => {
    const markup = markupFor("SCHOOLS_DIRECTORY", []);
    expect(markup).toContain("Not listed");
    expect(markup).not.toContain("Option one");
  });
});

describe("club form builder choices", () => {
  const start = () => {
    const added = addField({ definition: structuredClone(formTemplates[0].definition), recipients: [] } as never, formTemplates[0].definition.sections[0]!.id);
    const id = added.definition.sections[0]!.fields.at(-1)!.id;
    return { spec: updateField(added, id, { type: "RADIO" }), id };
  };
  const last = (spec: ReturnType<typeof start>["spec"]) => spec.definition.sections[0]!.fields.at(-1)!;

  it("keeps no typed placeholders for a directory, and brings defaults back for typed choices", () => {
    const { spec, id } = start();
    const sourced = updateField(spec, id, { optionSource: "SCHOOLS_DIRECTORY", options: [] });
    expect(last(sourced).options).toEqual([]);
    expect(last(updateField(sourced, id, { optionSource: undefined, options: [] })).options).toEqual(["Option 1", "Option 2"]);
  });

  it("drops the directory when the type can no longer use one", () => {
    const { spec, id } = start();
    const changed = updateField(updateField(spec, id, { optionSource: "SCHOOLS_DIRECTORY", options: [] }), id, { type: "MULTISELECT" });
    expect(last(changed).optionSource).toBeUndefined();
    expect(last(changed).options).toEqual(["Option 1", "Option 2"]);
  });
});
