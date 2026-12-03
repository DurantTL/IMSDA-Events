import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireSystemAdministrator: vi.fn(),
  rejectCrossOriginRequest: vi.fn(),
  listHonors: vi.fn(),
  createMany: vi.fn(),
  update: vi.fn(),
  writeAuditLog: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/organizations/access", () => ({ requireSystemAdministrator: mocks.requireSystemAdministrator, requireClubsAdministration: mocks.requireSystemAdministrator, requireClubOrganizationAdministration: mocks.requireSystemAdministrator }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/prisma", () => {
  const client = {
    honor: {
      createMany: mocks.createMany,
      update: mocks.update,
      findMany: async () => (await mocks.listHonors()).map((honor: Record<string, unknown>) => ({ ...honor, updatedAt: new Date(), _count: { offerings: 0 }, requirementSets: [] })),
    },
    $transaction: (work: (tx: unknown) => unknown) => work(client),
  };
  return { getPrisma: () => client };
});

import { POST } from "@/app/api/admin/honors/import/route";
import { honorCsvTemplate, parseHonorCsv, planHonorImport } from "@/modules/honors/catalog-csv";

const existing = [
  { id: "h-1", code: "AC-001", name: "Knot Tying", description: "", isActive: true, catalogNumber: null, category: null },
  { id: "h-2", code: "HM-010", name: "Camping Skills I", description: "Basic camping", isActive: true, catalogNumber: null, category: null },
];
const csv = [
  "Code,Name,Description,Active",
  "ac-001,Knot Tying,,",
  "HM-010,Camping Skills I,Updated text,",
  "NA-020,Birds,,yes",
  ",No Code,,",
  "NA-020,Birds again,,",
  "OD-001,Orienteering,,maybe",
].join("\n");

const request = (body: unknown) => new Request("https://events.imsda.test/api/admin/honors/import", {
  method: "POST",
  headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
  body: JSON.stringify(body),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSystemAdministrator.mockResolvedValue({ id: "admin-1" });
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.listHonors.mockResolvedValue(existing);
});

describe("honor catalog CSV (#385)", () => {
  it("offers a template with the catalog's columns", () => {
    expect(honorCsvTemplate().trim()).toBe('"Code","Name","Description","Active","Catalog Number","Category","Skill Level","Year Introduced","Approval Authority","Answer Key URL"');
  });

  it("accepts optional Catalog Number and Category columns (#531), keeping leading zeros", () => {
    const rows = parseHonorCsv([
      "Code,Name,Catalog Number,Category",
      "AC-001,Knot Tying,005850,Outdoor Industries",
      "HM-010,Camping Skills I,,",
      "NA-020,Birds,005180,Reacreation",
      "NA-021,Bats,005170,Underwater Basket Weaving",
      "NA-022,Bears,00 51?,Nature",
    ].join("\n"));
    expect(rows[4].catalogNumber).toBeUndefined();
    expect(rows[4].problems[0]).toMatch(/letters, digits, or dashes/);
    expect(rows[0]).toMatchObject({ catalogNumber: "005850", category: "OUTDOOR_INDUSTRIES", problems: [] });
    expect(rows[1].catalogNumber).toBeUndefined();
    expect(rows[1].category).toBeUndefined();
    expect(rows[2]).toMatchObject({ category: "RECREATION", problems: [] });
    expect(rows[3].problems[0]).toMatch(/isn't one of the honor catalog's categories/);

    const plan = planHonorImport(rows, existing);
    expect(plan.map((step) => step.action)).toEqual(["UPDATE", "SKIP", "ADD", "SKIP", "SKIP"]);
  });

  it("saves the catalog number and category on add and update", async () => {
    const withCatalog = "Code,Name,Catalog Number,Category\nAC-001,Knot Tying,005850,Outdoor Industries\nNA-020,Birds,005180,Nature";
    expect((await POST(request({ csv: withCatalog, confirm: true }))).status).toBe(200);
    expect(mocks.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ code: "NA-020", catalogNumber: "005180", category: "NATURE" })],
    });
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: "h-1" },
      data: expect.objectContaining({ catalogNumber: "005850", category: "OUTDOOR_INDUSTRIES" }),
    });
  });

  it("reads the optional wiki fact columns (#2111) and gives a plain message for each invalid value", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    const thisYear = 2026;
    const rows = parseHonorCsv([
      "Code,Name,Skill Level,Year Introduced,Approval Authority,Answer Key URL",
      "AC-001,Knot Tying,2,1928,General Conference,https://wiki.pathfindersonline.org/w/AY_Honors/Knot_Tying/Answer_Key",
      "HM-010,Camping Skills I,,,,",
      "NA-020,Birds,4,,,",
      "NA-021,Bats,,1899,,",
      `NA-022,Bears,,${thisYear + 1},,`,
      "NA-023,Bees,,19x0,,",
      "NA-024,Bugs,,,,https://example.com/answers",
      "NA-025,Owls,,,,http://wiki.pathfindersonline.org/w/AY_Honors/Owls/Answer_Key",
      `NA-026,Ants,1,${thisYear},North American Division,`,
      `NA-027,Eels,,,${"x".repeat(121)},`,
    ].join("\n"));
    vi.useRealTimers();
    expect(rows[9].problems[0]).toBe("Approval authority should be 120 characters or fewer.");
    expect(rows[0]).toMatchObject({ skillLevel: 2, yearIntroduced: 1928, approvalAuthority: "General Conference", problems: [] });
    expect(rows[0].answerKeyUrl).toBe("https://wiki.pathfindersonline.org/w/AY_Honors/Knot_Tying/Answer_Key");
    expect(rows[1]).toMatchObject({ problems: [] });
    expect(rows[1].skillLevel).toBeUndefined();
    expect(rows[1].yearIntroduced).toBeUndefined();
    expect(rows[1].approvalAuthority).toBeUndefined();
    expect(rows[1].answerKeyUrl).toBeUndefined();
    expect(rows[2].problems[0]).toBe('Skill level "4" should be 1, 2, or 3.');
    for (const index of [3, 4, 5]) expect(rows[index].problems[0]).toMatch(/Year introduced .* should be a four-digit year from 1900 to this year\./);
    for (const index of [6, 7]) expect(rows[index].problems[0]).toMatch(/should be an https page address on the Pathfinder Wiki/);
    expect(rows[8]).toMatchObject({ skillLevel: 1, yearIntroduced: thisYear, problems: [] });
  });

  it("keeps stored wiki facts when the cells are blank, and updates them when they change", () => {
    const stored = [{ ...existing[0], skillLevel: 2, yearIntroduced: 1928, approvalAuthority: "General Conference", answerKeyUrl: null }];
    const blank = planHonorImport(parseHonorCsv("Code,Name,Skill Level,Year Introduced,Approval Authority,Answer Key URL\nAC-001,Knot Tying,,,,"), stored);
    expect(blank[0].action).toBe("SKIP");
    const same = planHonorImport(parseHonorCsv("Code,Name,Skill Level\nAC-001,Knot Tying,2"), stored);
    expect(same[0].action).toBe("SKIP");
    const changed = planHonorImport(parseHonorCsv("Code,Name,Skill Level\nAC-001,Knot Tying,3"), stored);
    expect(changed[0].action).toBe("UPDATE");
    const added = planHonorImport(parseHonorCsv("Code,Name,Approval Authority\nAC-001,Knot Tying,North American Division"), stored);
    expect(added[0].action).toBe("UPDATE");
  });

  it("saves only the filled wiki facts on add and update", async () => {
    const body = "Code,Name,Skill Level,Year Introduced\nAC-001,Knot Tying,3,\nNA-020,Birds,1,1928";
    expect((await POST(request({ csv: body, confirm: true }))).status).toBe(200);
    expect(mocks.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ code: "NA-020", skillLevel: 1, yearIntroduced: 1928, approvalAuthority: null, answerKeyUrl: null })] });
    const data = mocks.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ skillLevel: 3 });
    expect(data).not.toHaveProperty("yearIntroduced");
  });

  it("matches by code, updates only what changed, and never guesses", () => {
    const plan = planHonorImport(parseHonorCsv(csv), existing);
    expect(plan.map((step) => [step.row.code, step.action])).toEqual([
      ["AC-001", "SKIP"],
      ["HM-010", "UPDATE"],
      ["NA-020", "ADD"],
      ["", "SKIP"],
      ["NA-020", "SKIP"],
      ["OD-001", "SKIP"],
    ]);
    expect(plan[0].message).toMatch(/nothing to change/);
    expect(plan[4].message).toMatch(/earlier in the file/);
    expect(plan[5].message).toMatch(/Yes or No/);
  });

  it("previews without saving, then saves in one transaction, audited with counts", async () => {
    const preview = await POST(request({ csv }));
    expect(preview.status).toBe(200);
    expect(mocks.createMany).not.toHaveBeenCalled();

    const saved = await POST(request({ csv, confirm: true }));
    expect(saved.status).toBe(200);
    expect(mocks.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ code: "NA-020", name: "Birds", isActive: true })] });
    expect(mocks.update).toHaveBeenCalledWith({ where: { id: "h-2" }, data: expect.objectContaining({ description: "Updated text" }) });
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: "HONOR_CATALOG_IMPORTED", metadata: { rows: 6, added: 1, updated: 1, skipped: 4 },
    }), expect.anything());
  });

  it("is for system administrators only", async () => {
    const { AccessDeniedError } = await import("@/modules/access/authorization");
    mocks.requireSystemAdministrator.mockRejectedValueOnce(new AccessDeniedError("No.", 403, "PERMISSION_DENIED"));
    expect((await POST(request({ csv }))).status).toBe(403);
  });
});
