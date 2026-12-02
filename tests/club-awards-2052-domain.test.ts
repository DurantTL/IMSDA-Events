import { describe, expect, it } from "vitest";
import {
  CLUB_AWARD_NAME_MAX,
  clubAwardActiveKey,
  clubAwardPrintQuery,
  clubAwardRefId,
  parseClubAwardName,
  parseClubAwardQuery,
} from "@/modules/club-certificates/club-award-domain";
import { certificateCheckView, certificateKindLabels } from "@/modules/club-certificates/domain";

/** Club award certificates (#2052): the name, the stable key, the print query and the check page's view. Synthetic data only. */

describe("award name", () => {
  it("trims and squeezes spaces", () => expect(parseClubAwardName("  Best   Drill  Team ")).toBe("Best Drill Team"));
  it("refuses blank, too long and line breaks", () => {
    expect(parseClubAwardName("   ")).toBeNull();
    expect(parseClubAwardName("x".repeat(CLUB_AWARD_NAME_MAX + 1))).toBeNull();
    expect(parseClubAwardName("x".repeat(CLUB_AWARD_NAME_MAX))).not.toBeNull();
    expect(parseClubAwardName("Best\nDrill")).toBeNull();
    expect(parseClubAwardName("Best\rDrill")).toBeNull();
    expect(parseClubAwardName(42)).toBeNull();
  });
});

describe("one valid certificate per club, award and date", () => {
  it("gives the same key for spacing and capitals only", () => {
    expect(clubAwardRefId("Best  Drill Team ")).toBe(clubAwardRefId("best drill team"));
    expect(clubAwardRefId("Best Drill Team")).toBe("best drill team");
  });
  it("keeps punctuation and non-Latin letters, so different names never merge and the key is never empty", () => {
    expect(clubAwardRefId("Best Drill Team!")).not.toBe(clubAwardRefId("Best Drill Team"));
    expect(clubAwardRefId("Mejor club")).not.toBe(clubAwardRefId("Mejor Club!"));
    expect(clubAwardRefId("最優秀")).toBe("最優秀");
    expect(clubAwardRefId("最優秀")).not.toBe(clubAwardRefId("最高"));
    expect(clubAwardRefId("!!!")).not.toBe("");
  });
  it("changes the key with the club, the award or the date, and never collides with a person's certificate", () => {
    const base = { organizationId: "club-1", awardName: "Best Drill Team", awardDate: "2026-11-14" };
    const key = clubAwardActiveKey(base);
    expect(clubAwardActiveKey({ ...base })).toBe(key);
    expect(clubAwardActiveKey({ ...base, organizationId: "club-2" })).not.toBe(key);
    expect(clubAwardActiveKey({ ...base, awardName: "Best Marching" })).not.toBe(key);
    expect(clubAwardActiveKey({ ...base, awardDate: "2026-11-15" })).not.toBe(key);
    expect(key).toContain("|CLUB_AWARD|");
  });
});

describe("print query", () => {
  it("reads a valid query, drops repeats and blanks", () => {
    const result = parseClubAwardQuery({ award: " Best Drill ", date: "2026-11-14", club: ["club-1", "club-2,club-1", " "] });
    expect(result).toEqual({ ok: true, input: { awardName: "Best Drill", awardDate: "2026-11-14", clubIds: ["club-1", "club-2"] } });
  });
  it("says what is wrong", () => {
    expect(parseClubAwardQuery({ date: "2026-11-14", club: "c" })).toMatchObject({ ok: false });
    expect(parseClubAwardQuery({ award: "A", date: "2026-02-31", club: "c" })).toMatchObject({ ok: false, message: "Pick the award date." });
    expect(parseClubAwardQuery({ award: "A", date: "2026-11-14" })).toMatchObject({ ok: false, message: "Pick at least one club." });
  });
  it("round trips through the print link", () => {
    const input = { awardName: "Best Drill", awardDate: "2026-11-14", clubIds: ["club-1", "club-2"] };
    const query = clubAwardPrintQuery(input);
    expect(parseClubAwardQuery({ award: query.get("award") ?? "", date: query.get("date") ?? "", club: query.getAll("club") })).toEqual({ ok: true, input });
  });
});

describe("check view", () => {
  const record = { kind: "CLUB_AWARD" as const, title: "Best Drill Team", completedOn: "2026-11-14", clubName: "Test Pathfinders", voidedAt: null };
  it("names the kind, award, date and club, and says the conference issued it", () => {
    expect(certificateCheckView(record)).toEqual({ status: "GENUINE", kindLabel: "Club award", title: "Best Drill Team", completedOn: "November 14, 2026", clubName: "Test Pathfinders", issuedByConference: true });
    expect(certificateKindLabels.CLUB_AWARD).toBe("Club award");
  });
  it("shows nothing for a withdrawn or unknown one", () => {
    expect(certificateCheckView({ ...record, voidedAt: new Date("2026-11-20T00:00:00Z") })).toMatchObject({ status: "WITHDRAWN" });
    expect(certificateCheckView(null)).toEqual({ status: "NOT_FOUND" });
  });
  it("says the conference withdrew a withdrawn award, and nothing extra for a club's own certificate", () => {
    const withdrawn = { ...record, voidedAt: new Date("2026-11-20T00:00:00Z") };
    expect(certificateCheckView(withdrawn)).toEqual({ status: "WITHDRAWN", issuedByConference: true });
    expect(certificateCheckView({ ...withdrawn, kind: "CLASS" })).toEqual({ status: "WITHDRAWN" });
  });
  it("leaves the conference flag off a club's own certificates", () => {
    expect(certificateCheckView({ ...record, kind: "HONOR" })).not.toHaveProperty("issuedByConference");
  });
});
