import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: vi.fn() }));
vi.mock("@/modules/club-forms/versions", () => ({ recordClubFormTemplateVersion: vi.fn() }));

import { clubFormTemplateSeeds, filledClubFormTemplateSeeds } from "@/modules/club-forms/definitions";
import { sectionNotesSchema, templateSpecProblems } from "@/modules/club-forms/domain";
import { syncClubFormTemplates } from "@/modules/club-forms/templates";
import { buildTeamForm, type TeamFormInput } from "@/modules/club-teams/team-form";
import { BRANDING_TEXT_PLACEHOLDERS, fillBrandingDeep, matchesUnfilledTemplate, fillBrandingText, remainingPlaceholders, theName, youthDepartmentContactLine } from "@/modules/forms/branding-text";
import { PBE_RELEASE_NOTICE, formTemplateDefinitionSchema, formTemplates, getFormTemplate, registrationFormDefinitionSchema } from "@/modules/forms/definition";
import { rawCodeFormTemplates } from "@/modules/forms/form-template-library-domain";
import { syncSeededFormTemplates } from "@/modules/forms/seeded-templates";
import { adventurerInformationTemplates, ADVENTURER_YOUTH_CONTACT } from "@/modules/information-forms/adventurer-templates";
import { informationFormDefinitionIssues, ADVENTURER_PHOTO_RELEASE_TEXT, isVerbatimAllowedText } from "@/modules/information-forms/definition";
import { DEFAULT_BRANDING, resolveBranding } from "@/modules/system-admin/branding-domain";
import { SEEDED_BRANDING_ROW } from "./support/seeded-branding";

/**
 * Built-in form text names the conference through placeholders (#2026, part 4d). With the seeded settings the filled text must
 * be byte-identical to the text the forms had before. The SHA-256 values below were taken from the forms' text as it stood
 * before the placeholders (the whole seed or template as JSON, and each verbatim text), so a changed word shows here.
 */
const SEEDED = resolveBranding({ ...SEEDED_BRANDING_ROW, emailHelpPhone: "(515) 223-1197" });
const EXAMPLE = resolveBranding({
  organizationName: "Synthetic Conference of Churches", shortName: "Synthetic Conference", conferenceAbbreviation: "SC",
  clubHelpEmail: "youth@example.test", emailHelpPhone: "(515) 555-0100",
});
const BLANK = DEFAULT_BRANDING;
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const BEFORE: Record<string, string> = {
  "club:pathfinder_membership_application": "f7c6ab342180e52fac740119e1fbc4b6d0a7681162be7e408f5da0f35bc1772a",
  "club:pathfinder_staff_service_information": "96222b2b739851b68e3df31fa4b2e8f12e5a5bdbf5b8dc868ef30f76fb80d18a",
  "club:off_premises_permission_slip": "7cc411f2cbe9c56ff8115c1217b078ba113845a5dc7089afcc67d637ee0d6b1c",
  "club:transportation_passenger_list": "73983b8d9572d9e35013b55cc57c9435b03347ccc48a6f33e5ea28ce4c4b6c1b",
  "club:club_tlt_application": "c861f41068b7be9171b7bc5a49c67d186b570321dc25ebedef6a51a21ceb9868",
  "club:club_pathfinder_of_the_year": "de2faa724e2090173a7d812c68eb31321df27e5064a1e7e5c095cf06d4958882",
  "club:club_tlt_of_the_year": "d5d63e259992c350d29234f8b097fe0db36121d7774a33dccd3b9cf08d34bddb",
  "club:tlt_program_recommendation": "f1f2cdd5cc3906334c480bfecd1bd5c78eb4663375f731e511c2a7b7fee9cdfd",
  "club:can_collecting_report": "ab6d03cb0b1f14d45d2caef93958aa99e04c07561544ca1c2c6ba848381a8446",
  "club:pathfinder_photo_video_release": "5441c8f24b1161785382cced7f78a6fc6ac8682d92902838374745d28946c70f",
  // Added later with the placeholders already in place: its text with the seeded settings, frozen the same way.
  "club:adventurer_membership_application": "ad9dc056ebb6c0efb55cedad85a210f63fb7fa675977d7b516c655b158f492f5",
  "form:simple_rsvp": "09f6e4a7d60c7ffead2e1b4a174ffa064f6574329ce10c4bd23d6294a0b3ac44",
  "form:retreat_registration": "63f4976569c41cc3b176b954f2cde2aa27b80db9261dcf7d6d1f4d636530dfad",
  "form:household_interest": "9825657a88397b3174d3daf166ee750985ba9ec02db0112b59d17ecb5e654990",
  "form:womens_retreat_export": "d8f1176689905ba4830f996c6077a4fe52c44549663aa58c6ace3d2afcf2076c",
  "form:man_camp_export": "3bc17c3d42a341905a6be36431528d7685c1779bad965f167dcd91b0264271bb",
  "form:spring_camporee_export": "7df6bc815b6e892b1a77b60cbdbc0acb344c2fd9b095e828462c577234076067",
  "form:fall_camporee": "bb497f6f447c8631b0acbb175d56fcceff302210da68ba45f243d2c63570d359",
  "form:camp_meeting_export": "d65838896aca2b2ee2d533edd1e2c672c887a7166d587158b9d2ce6fee8f675b",
  "form:honors_weekend": "82555e619a13cdd74e617fefe70245f9b415db3e847aadb48e7c471ab8ced95b",
  "form:leadership_weekend": "def4b0312282743158d5e7cc04b0f682748a9008621c5013f011316657a14715",
  "form:tlt_retreat": "515ac67b0a89769a10a2d55d126505a31ef051921f5896c23dec4716a7f892fb",
  "form:outdoor_school": "cf66be3797a78314a910c8b0db2885ac5a22ad192754f7b28ca946a5dd79aada",
  "form:music_festival": "928ecece6c4d52a413058aca5e8e5027ef8078304c13cb6893d02dca07f3da6e",
  "form:hispanic_institute": "3c7d8f54075bd051b523fbd88d8d4297fb7c78b428ab43d76ac92249cdf8df58",
  "form:tlt_opportunities": "201564681a21d6372a8178f9551968e51b3a14f8c776b46e57807884be776e62",
  "form:pathfinder_of_the_year": "296d37a942d7ae30b125d59ab73bd55f43710664c31a75939ec7e3e2e8b41349",
  "form:tlt_of_the_year": "ef8ac45f88c04e6ea586f2c6f801d84d2439cc9e1bea1ceb1540238333da3590",
  "form:tlt_application": "2ebe0f9cba697f61de068226b44dafda6f770989679708056222c66ace8911b0",
  "form:conference_patches_pins": "236665b3744ce6f1c9055d96f708249b2cd8c4fe70fa3502dfa91dd416d2d139",
  "form:pbe_registration": "9ce5cbaf38841f37bd98c5f56a51beb34f27379843bf8a7b16b86bcd41e3f972",
  "form:blank_form": "dcc576c5b0f6df01cbfc6c355ddfdd1637fa3ee64868a530206087f4f8b13820",
  "form:blank_club_form": "ed6b6e5a65c0c01f0d021c83b8bf62e8379d9907a0be6ca0decc630550a4fd00",
  "form:adventurer_club_application": "85106bd77e1e426eab8f33808efd43498ed61c87a5acc4fd6be7cf6ae4dca271",
  "form:adventurer_monthly_report": "c31df8306b0e30f497f8f79f4cd5f6a195b3cdb722ee11fa6c873bdd13d23264",
  "form:adventurer_photo_video_release": "f269f2618219f2d5cb9582d978405b13febbf49a4eb2eaf3cbcbb8366b5294d9",
  "form:adventurer_annual_registration": "7aab041a8d90a4190f10e504c969e8da86847813824e9c54bf4f6bb34209640f",
  // The Spanish Adventurer forms, frozen the same way.
  "club:adventurer_membership_application_es": "ef47c19c49625fc1a728ba2a2dd4a06e6faad20395c53c009206bd60454f9b62",
  "form:adventurer_club_application_es": "3fcbb2ac545e9fa075ae1122da39cf62a76cffe7464f85fca7cb8b3f0ca8a976",
  "form:adventurer_monthly_report_es": "b8980ef8013bf95058463dabfc34eb63ba33b1d4d025da0c0aa0e1a58e713440",
  "form:adventurer_photo_video_release_es": "57e7558d7493b380cc736817ac7d68034b2db367b4a5e950476a53521f9b73e5",
  "form:adventurer_annual_registration_es": "9d124917894b63937e0761693dee54eb0e9ffb69f1ccd3c887cb1dcea77f2fbd",
  "pbe": "032f76e3954f33bf8f24b2107601b14a974dd370b13c38535c37aa64280afe0b",
  "advPhoto": "bc4b07cd2e9ee4d16138ff8a2ced4cd6d2faaa29a66e4ce004890aa988337c26",
  "advContact": "753b27410a58146c91a299438ff55dc75fe3ea35b197b8d34a1a3c7437da29fe",
};

describe("seeded settings give the text the forms had before (#2026 4d)", () => {
  it("every club form seed is byte-identical", () => {
    const filled = filledClubFormTemplateSeeds(SEEDED);
    expect(filled.map((seed) => seed.key)).toEqual(clubFormTemplateSeeds.map((seed) => seed.key));
    for (const seed of filled) expect(sha(seed), seed.key).toBe(BEFORE[`club:${seed.key}`]);
  });

  it("every built-in form template is byte-identical", () => {
    expect(formTemplates.length).toBeGreaterThan(20);
    for (const template of formTemplates) expect(sha(getFormTemplate(template.key, SEEDED)), template.key).toBe(BEFORE[`form:${template.key}`]);
  });

  it("the Bible Experience release notice, the Adventurer photo release and the youth contact line are byte-identical", () => {
    expect(sha(fillBrandingText(PBE_RELEASE_NOTICE, SEEDED))).toBe(BEFORE.pbe);
    expect(sha(fillBrandingText(ADVENTURER_PHOTO_RELEASE_TEXT, SEEDED))).toBe(BEFORE.advPhoto);
    expect(sha(fillBrandingText(ADVENTURER_YOUTH_CONTACT, SEEDED))).toBe(BEFORE.advContact);
    expect(fillBrandingText(ADVENTURER_YOUTH_CONTACT, SEEDED)).toBe("Questions? Call the Youth Department at (515) 223-1197 or email youth@imsda.org");
  });

  it("the changed words read as before", () => {
    const slip = filledClubFormTemplateSeeds(SEEDED).find((seed) => seed.key === "off_premises_permission_slip")!;
    expect((slip.definition as { title: string }).title).toBe("Iowa-Missouri Conference, Pathfinder/Adventurer Club, Permission Slip for Off-Premises Activities");
    const application = filledClubFormTemplateSeeds(SEEDED).find((seed) => seed.key === "pathfinder_membership_application")!;
    expect(JSON.stringify(application.sectionNotes)).toContain("its sponsoring church and the Iowa-Missouri Conference of Seventh-day Adventists, and their leaders");
    expect(getFormTemplate("tlt_application", SEEDED)!.definition.description).toBe("Iowa-Missouri Conference Pathfinders. Apply for the Conference TLT Program.");
    expect(fillBrandingText(PBE_RELEASE_NOTICE, SEEDED)).toContain("by or on behalf of the IA-MO Conference Youth Department during Youth Department events");
  });
});

describe("the placeholders", () => {
  const raw = { seeds: clubFormTemplateSeeds, forms: formTemplates, notice: PBE_RELEASE_NOTICE, contact: ADVENTURER_YOUTH_CONTACT, release: ADVENTURER_PHOTO_RELEASE_TEXT };

  it("are only the named ones", () => {
    const used = remainingPlaceholders(raw);
    expect(used.length).toBeGreaterThan(3);
    for (const name of used) expect(BRANDING_TEXT_PLACEHOLDERS, name).toContain(name);
  });

  it.each([["example", EXAMPLE], ["blank", BLANK], ["seeded", SEEDED]])("leave nothing unfilled, no \"undefined\" and no stray punctuation with the %s settings", (_name, branding) => {
    const filled = fillBrandingDeep(raw, branding);
    expect(remainingPlaceholders(filled)).toEqual([]);
    const text = JSON.stringify(filled);
    for (const part of [...text.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1]!)) {
      expect(part, part.slice(0, 60)).not.toMatch(/undefined|\{\s*\}|\[object|\s[,;:]|[,;:]\s*$|,,|\.\.(?!\.)|\s{2,}\S|the the /i);
    }
  });

  it("use the example conference's names and nothing of the seeded one", () => {
    const text = JSON.stringify(fillBrandingDeep({ seeds: clubFormTemplateSeeds, tlt: getFormTemplate("tlt_application", EXAMPLE), notice: PBE_RELEASE_NOTICE, release: ADVENTURER_PHOTO_RELEASE_TEXT }, EXAMPLE));
    expect(text).toContain("the Synthetic Conference of Churches and its affiliated Pathfinder Clubs");
    expect(text).toContain("Synthetic Conference, Pathfinder/Adventurer Club, Permission Slip");
    expect(text).toContain("helps the Synthetic Conference TLT leadership");
    expect(text).toContain("Synthetic Conference Pathfinders. Apply for the Conference TLT Program.");
    expect(text).toContain("on behalf of the SC Conference Youth Department");
    expect(text).not.toMatch(/Iowa|Missouri|IMSDA|imsda|IA-MO/);
  });

  it("fall back to a name without the seeded conference when nothing is set", () => {
    expect(getFormTemplate("tlt_application")!.definition.description).toBe("Events Pathfinders. Apply for the Conference TLT Program.");
    expect(fillBrandingText("{theOrganizationName}", BLANK)).toBe("the Events");
    expect(fillBrandingText("{abbreviation} Conference", resolveBranding({ organizationName: "Grace Union", shortName: "Grace Conference" }))).toBe("Grace Conference");
  });

  it("never expand a name's own braces and leave other braces alone", () => {
    const odd = resolveBranding({ organizationName: "A {shortName} B", shortName: "{organizationName}" });
    expect(fillBrandingText("{organizationName}|{shortName}|{other}|{}", odd)).toBe("A {shortName} B|{organizationName}|{other}|{}");
    expect(fillBrandingText("a {toString} b {constructor}", EXAMPLE)).toBe("a {toString} b {constructor}");
  });

  it("make 'the' once, and not after a name that already starts with it", () => {
    expect(theName("Grace Conference")).toBe("the Grace Conference");
    expect(theName("The Grace Conference")).toBe("the Grace Conference");
  });

  it("leave the youth line off when there is neither a phone nor an email, and read naturally with one", () => {
    expect(youthDepartmentContactLine({})).toBe("");
    expect(youthDepartmentContactLine({ clubHelpEmail: "youth@example.test" })).toBe("Questions? Email the Youth Department at youth@example.test");
    expect(youthDepartmentContactLine({ generalHelpPhone: "(515) 555-0100" })).toBe("Questions? Call the Youth Department at (515) 555-0100");
    const form = getFormTemplate("adventurer_club_application", BLANK)!;
    expect(form.definition.sections[0]!.description).toBe("");
  });
});

describe("the longest names the settings allow still fit every form's length limits", () => {
  // The Platform settings limits: organization name 120, short name 40, abbreviation 12, a club help address 254, a phone 40.
  const LONGEST = resolveBranding({
    organizationName: "O".repeat(120), shortName: "S".repeat(40), conferenceAbbreviation: "A".repeat(12),
    clubHelpEmail: `\${"e".repeat(64)}@\${"d".repeat(180)}.org`, emailHelpPhone: "1".repeat(40),
  });
  it("for the built-in form templates and the club form seeds, so a sync never fails on a long name", () => {
    expect(LONGEST.conferenceAbbreviation).toHaveLength(12);
    for (const template of formTemplates) {
      const filled = getFormTemplate(template.key, LONGEST)!;
      expect(formTemplateDefinitionSchema.safeParse(filled.definition).success, template.key).toBe(true);
    }
    for (const seed of filledClubFormTemplateSeeds(LONGEST)) {
      const definition = registrationFormDefinitionSchema.parse(seed.definition);
      expect(sectionNotesSchema.safeParse(seed.sectionNotes).success, seed.key).toBe(true);
      expect(templateSpecProblems({ ...seed, definition }), seed.key).toEqual([]);
    }
  });

  it("with the longest abbreviation worked out from a short name (17 characters), every template still fits", () => {
    const derived = resolveBranding({
      organizationName: "O".repeat(120), shortName: "Seventeen Letters Conference",
      clubHelpEmail: `${"e".repeat(64)}@${"d".repeat(180)}.org`, emailHelpPhone: "1".repeat(40),
    });
    expect(derived.conferenceAbbreviation).toHaveLength(17);
    for (const template of formTemplates) {
      expect(formTemplateDefinitionSchema.safeParse(getFormTemplate(template.key, derived)!.definition).success, template.key).toBe(true);
    }
  });

  it("a name with no abbreviation stored gets a short one, never one that is too long", () => {
    expect(resolveBranding({ shortName: "Southwestern Missouri Valley Conference" }).conferenceAbbreviation).toBe("SMV");
    expect(resolveBranding({ shortName: "Grace Conference" }).conferenceAbbreviation).toBe("Grace");
    expect(resolveBranding({ shortName: "Iowa-Missouri Conference" }).conferenceAbbreviation).toBe("Iowa-Missouri");
    expect(resolveBranding({ shortName: "Seventeen Letters Conference" }).conferenceAbbreviation).toBe("Seventeen Letters");
    expect(resolveBranding({ shortName: "Seventeen Letters! Conference" }).conferenceAbbreviation).toBe("SL");
    expect(resolveBranding({ shortName: "Grace Conference", conferenceAbbreviation: "x".repeat(30) }).conferenceAbbreviation).toBe("Grace");
    expect(resolveBranding({ shortName: "Grace Conference", conferenceAbbreviation: " GC " }).conferenceAbbreviation).toBe("GC");
  });
});

describe("the Adventurer forms still pass the information form check and the exact-text allowlist", () => {
  it.each([["seeded", SEEDED], ["example", EXAMPLE], ["blank", BLANK]])("with the %s settings", (_name, branding) => {
    for (const template of adventurerInformationTemplates) {
      const filled = getFormTemplate(template.key, branding)!;
      expect(informationFormDefinitionIssues(filled.definition), template.key).toEqual([]);
    }
    expect(isVerbatimAllowedText(fillBrandingText(ADVENTURER_PHOTO_RELEASE_TEXT, branding))).toBe(true);
  });

  it.each(["Example Conference (Churches)", "Example Conference: North", "St. Mary's & Sons Conference, Inc."])("accepts the name %s in every place", (name) => {
    const text = ADVENTURER_PHOTO_RELEASE_TEXT.replaceAll("{theOrganizationName}", `the ${name}`);
    expect(isVerbatimAllowedText(text)).toBe(true);
    expect(isVerbatimAllowedText(text.replace(`the ${name}`, "the Another Conference"))).toBe(false);
  });

  it("refuses an edited release, a different name in each place, a name that reads as sensitive, and an unfilled placeholder", () => {
    const filled = fillBrandingText(ADVENTURER_PHOTO_RELEASE_TEXT, EXAMPLE);
    expect(isVerbatimAllowedText(filled.replace("and/or", "or"))).toBe(false);
    expect(isVerbatimAllowedText(filled.replace("the Synthetic Conference of Churches", "the Other Conference", ))).toBe(false);
    expect(isVerbatimAllowedText(ADVENTURER_PHOTO_RELEASE_TEXT)).toBe(false);
    expect(isVerbatimAllowedText(`${filled} Please tell us your medical history.`)).toBe(false);
    const sensitive = filled.replaceAll("the Synthetic Conference of Churches", "the Medical Insurance Health Conference");
    expect(isVerbatimAllowedText(sensitive)).toBe(true);
    expect(isVerbatimAllowedText(sensitive, () => false)).toBe(false);
    for (const name of ["Group {Conference}", "Group <b>Conference</b>"]) {
      expect(isVerbatimAllowedText(filled.replaceAll("the Synthetic Conference of Churches", `the ${name}`)), JSON.stringify(name)).toBe(false);
    }
    expect(isVerbatimAllowedText(filled.replaceAll("the Synthetic Conference of Churches", `the ${"N".repeat(151)}`))).toBe(false);
  });
});

describe("the team form's wording from settings", () => {
  const base: TeamFormInput = {
    areaDate: "2027-01-16", areaPlaces: [], registrationClosesOn: null, settings: null, filled: null,
    branding: SEEDED,
  };
  it("names the conference from the abbreviation, with the seeded one unchanged", () => {
    const seeded = buildTeamForm(base);
    expect(seeded.datesParagraph).toContain("The IA/MO Conference Area Bible Experiences will be held January 16, 2027.");
    expect(seeded.datesParagraph).toContain("The IA-MO Conference dates are different from the other Conferences in this Union.");
    expect(seeded.datesParagraph).toContain("The Mid-America Union Bible Experience");
    expect(seeded.releaseText).toBe(fillBrandingText(PBE_RELEASE_NOTICE, SEEDED));
    const example = buildTeamForm({ ...base, branding: EXAMPLE });
    expect(example.datesParagraph).toContain("The SC Conference Area Bible Experiences will be held January 16, 2027.");
    expect(example.datesParagraph).toContain("The SC Conference dates are different");
    expect(example.releaseText).toContain("the SC Conference Youth Department");
    expect(`${example.datesParagraph}${example.releaseText}`).not.toMatch(/IA-MO|IA\/MO|undefined|\{/);
  });

  it("uses the short name when no abbreviation is stored, and reads naturally with nothing stored", () => {
    const fromShortName = buildTeamForm({ ...base, branding: resolveBranding({ organizationName: "Grace Union", shortName: "Grace Conference" }) });
    expect(fromShortName.datesParagraph).toContain("The Grace Conference Area Bible Experiences");
    expect(fromShortName.datesParagraph).toContain("The Grace Conference dates are different");
    const blank = buildTeamForm({ ...base, branding: BLANK });
    expect(`${blank.datesParagraph}${blank.releaseText}`).not.toMatch(/undefined|\{|Iowa|IA-MO/);
  });
});

describe("a sync fills the names from Platform settings", () => {
  it("the club form sync writes the filled wording and keeps the stored version rules", async () => {
    const created: Array<{ key: string; definition: unknown; sectionNotes: unknown }> = [];
    const client = {
      platformSettings: { findUnique: vi.fn().mockResolvedValue({ organizationName: "Synthetic Conference of Churches", shortName: "Synthetic Conference" }) },
      clubFormTemplate: {
        findMany: vi.fn().mockResolvedValue([]),
        upsert: vi.fn().mockImplementation(async ({ create }: { create: { key: string; definition: unknown; sectionNotes: unknown; version: number } }) => {
          created.push(create);
          return { id: `id_${create.key}`, version: create.version };
        }),
      },
    };
    const result = await syncClubFormTemplates(client as never);
    expect(result.updated).toHaveLength(clubFormTemplateSeeds.length);
    expect(created).toHaveLength(clubFormTemplateSeeds.length);
    const text = JSON.stringify(created);
    expect(text).toContain("Synthetic Conference, Pathfinder/Adventurer Club, Permission Slip");
    expect(text).toContain("the Synthetic Conference of Churches and its affiliated Pathfinder Clubs");
    expect(text).not.toMatch(/Iowa|Missouri|IMSDA|\{[A-Za-z]+\}/);
  });

  it("the form template sync writes the filled wording, and the seeded settings leave the stored text as it was", async () => {
    const run = async (row: Record<string, unknown> | null) => {
      const stored: Array<{ key: string; description: string; definition: { description: string } }> = [];
      const tx = {
        $executeRaw: vi.fn(),
        seededFormTemplate: {
          findUnique: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockImplementation(async ({ data }: { data: (typeof stored)[number] }) => { stored.push(data); return { id: `id_${data.key}` }; }),
        },
        seededFormTemplateVersion: { upsert: vi.fn() },
      };
      const client = { platformSettings: { findUnique: vi.fn().mockResolvedValue(row) }, $transaction: async (callback: (client: typeof tx) => Promise<void>) => callback(tx) };
      await syncSeededFormTemplates(client as never);
      return stored.find((entry) => entry.key === "tlt_application")!;
    };
    expect((await run({ organizationName: "Synthetic Conference of Churches", shortName: "Synthetic Conference" })).definition.description).toBe("Synthetic Conference Pathfinders. Apply for the Conference TLT Program.");
    expect((await run(SEEDED_BRANDING_ROW)).definition.description).toBe("Iowa-Missouri Conference Pathfinders. Apply for the Conference TLT Program.");
    expect((await run(null)).definition.description).toBe("Events Pathfinders. Apply for the Conference TLT Program.");
  });
});

describe("a changed name never writes a new version of a stored built-in template (#2026 4d)", () => {
  type Row = { id: string; key: string; version: number; latestSource: string; name: string; description: string; audience: string; definition: unknown };
  function database() {
    const rows = new Map<string, Row>();
    const calls = { create: 0, update: 0, version: 0 };
    let settings: Record<string, unknown> | null = null;
    const tx = {
      $executeRaw: vi.fn(),
      seededFormTemplate: {
        findUnique: vi.fn().mockImplementation(async ({ where }: { where: { key: string } }) => rows.get(where.key) ?? null),
        create: vi.fn().mockImplementation(async ({ data }: { data: Omit<Row, "id"> }) => {
          calls.create += 1;
          const row = { id: `id_${data.key}`, ...structuredClone(data) };
          rows.set(data.key, row);
          return row;
        }),
        update: vi.fn().mockImplementation(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
          calls.update += 1;
          const row = [...rows.values()].find((candidate) => candidate.id === where.id)!;
          Object.assign(row, structuredClone(data));
          return row;
        }),
      },
      seededFormTemplateVersion: { upsert: vi.fn().mockImplementation(async () => { calls.version += 1; }) },
    };
    const client = {
      platformSettings: { findUnique: vi.fn().mockImplementation(async () => settings) },
      $transaction: async (callback: (client: typeof tx) => Promise<void>) => callback(tx),
    };
    return {
      rows, calls,
      setNames: (next: Record<string, unknown> | null) => { settings = next; },
      sync: () => syncSeededFormTemplates(client as never),
    };
  }
  const OTHER = { organizationName: "Synthetic Conference of Churches", shortName: "Synthetic Conference", conferenceAbbreviation: "SC", clubHelpEmail: "youth@example.test", emailHelpPhone: "(515) 555-0100" };
  const contentVersioned = rawCodeFormTemplates().filter((template) => template.version === undefined).map((template) => template.key);

  it("covers the Bible Experience, TLT and Adventurer templates among others", () => {
    for (const key of ["pbe_registration", "tlt_application", "adventurer_photo_video_release", "adventurer_club_application"]) {
      expect(contentVersioned, key).toContain(key);
    }
  });

  it("creates with the filled names on a new database, then writes nothing when the names change, either way round", async () => {
    const db = database();
    db.setNames(OTHER);
    const first = await db.sync();
    expect(first.created.length).toBeGreaterThan(contentVersioned.length - 1);
    expect(JSON.stringify(db.rows.get("tlt_application")!.definition)).toContain("Synthetic Conference Pathfinders");
    const written = db.calls.create;
    const stored = JSON.stringify([...db.rows.values()]);
    // The Music Festival is event content that names its own festival, so the check is for the conference's names and the placeholders.
    expect(stored).not.toMatch(/Iowa-Missouri Conference|IMSDA|IA-MO|\{theOrganizationName\}|\{shortName\}|\{abbreviation/);

    for (const next of [SEEDED_BRANDING_ROW, null, { organizationName: "A Different Union", shortName: "Different" }, OTHER]) {
      db.setNames(next as Record<string, unknown> | null);
      const again = await db.sync();
      expect(again.updated, JSON.stringify(next)).toEqual([]);
      expect(again.created).toEqual([]);
      for (const key of contentVersioned) expect(again.unchanged.map((entry) => entry.key), key).toContain(key);
    }
    expect(db.calls.create).toBe(written);
    expect(db.calls.update).toBe(0);
    expect(db.calls.version).toBe(written);
    expect(JSON.stringify([...db.rows.values()])).toBe(stored);
  });

  it("still writes a new version when the code's own wording is different from what is stored", async () => {
    const db = database();
    db.setNames(SEEDED_BRANDING_ROW);
    await db.sync();
    const row = db.rows.get("tlt_application")!;
    row.description = "An earlier wording of the description.";
    db.setNames(OTHER);
    const result = await db.sync();
    expect(result.updated.map((entry) => entry.key)).toEqual(["tlt_application"]);
    expect(db.calls.update).toBe(1);
  });

  it("leaves a copy saved in the app alone", async () => {
    const db = database();
    db.setNames(SEEDED_BRANDING_ROW);
    await db.sync();
    db.rows.get("tlt_application")!.latestSource = "APP";
    db.setNames(OTHER);
    const result = await db.sync();
    expect(result.appOwned.map((entry) => entry.key)).toEqual(["tlt_application"]);
    expect(db.calls.update).toBe(0);
  });

  describe("the stored text is compared with the code's text word for word, names apart", () => {
    const raw = (key: string) => rawCodeFormTemplates().find((template) => template.key === key)!;
    const stored = (key: string, branding = EXAMPLE) => {
      const { description, definition } = raw(key);
      return fillBrandingDeep({ description, definition }, branding);
    };
    const same = (key: string, value: unknown) => matchesUnfilledTemplate(value, { description: raw(key).description, definition: raw(key).definition });
    const edit = (key: string, from: string, to: string) => {
      const text = JSON.stringify(stored(key));
      expect(text, from).toContain(from);
      return JSON.parse(text.replace(from, to)) as unknown;
    };

    it("matches the template under any names, including a name with punctuation", () => {
      for (const key of ["adventurer_photo_video_release", "pbe_registration", "tlt_application"]) {
        for (const branding of [SEEDED, EXAMPLE, BLANK, resolveBranding({ organizationName: "Example Conference (Churches): North", shortName: "Example Conference (North)", conferenceAbbreviation: "EC/N" })]) {
          expect(same(key, stored(key, branding)), key).toBe(true);
        }
      }
    });

    it("sees wording deleted beside a name: the photo release, at its first and a later name, and the Bible Experience notice", () => {
      const name = "the Synthetic Conference of Churches";
      expect(same("adventurer_photo_video_release", edit("adventurer_photo_video_release", `I release ${name} and its affiliated Adventurer Clubs from any`, `I release ${name} from any`))).toBe(false);
      expect(same("adventurer_photo_video_release", edit("adventurer_photo_video_release", `authorize ${name} and its affiliated Adventurer Clubs the`, `authorize ${name} the`))).toBe(false);
      expect(same("pbe_registration", edit("pbe_registration", "the SC Conference Youth Department permission", "the SC permission"))).toBe(false);
    });

    it("needs the same value at every place a name appears, across the whole template", () => {
      const text = JSON.stringify(stored("adventurer_photo_video_release"));
      const second = text.lastIndexOf("the Synthetic Conference of Churches");
      const changed = text.slice(0, second) + "the Other Conference" + text.slice(second + "the Synthetic Conference of Churches".length);
      expect(same("adventurer_photo_video_release", JSON.parse(changed))).toBe(false);
    });

    it("refuses a name with braces or tags, or one that is too long", () => {
      for (const name of ["Brace {x} Conference", "Tag <b> Conference", "N".repeat(151)]) {
        const branding = resolveBranding({ organizationName: name, shortName: "Example Conference", conferenceAbbreviation: "EC" });
        expect(same("adventurer_photo_video_release", stored("adventurer_photo_video_release", branding)), JSON.stringify(name)).toBe(false);
      }
    });
  });
});
