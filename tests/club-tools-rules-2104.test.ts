import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({}) }));
// Every feature is on, so each helper's answer comes from its role rule alone.
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: async () => true, listEnabledClubFeatures: async () => [] }));

import { rosterHealthAvailable } from "@/modules/club-features/roster-health";
import { clubToolRoleAllows, type ClubToolCapabilities } from "@/modules/club-features/tools";
import { clubCertificatesAvailable } from "@/modules/club-certificates/repository";
import { clubLettersAvailable } from "@/modules/club-letters/repository";
import { clubUnitsAvailable } from "@/modules/club-units/repository";
import { rosterChartsAvailable } from "@/modules/club-roster-charts/repository";
import { staffTrainingAvailable } from "@/modules/staff-training/repository";
import { clubDocumentsAvailable } from "@/modules/club-documents/repository";
import { clubEquipmentAvailable } from "@/modules/club-equipment/repository";
import { clubUnitScoringAvailable } from "@/modules/club-unit-scoring/repository";
import { clubQuizzesAvailable } from "@/modules/club-quizzes/repository";
import { clubLedgerAvailable } from "@/modules/club-ledger/repository";
import { canManageClubCourses } from "@/modules/training-courses/domain";
import { canManageMasterGuide } from "@/modules/master-guide/domain";
import { canSendClubMessages } from "@/modules/club-messages/domain";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * The Club tools tiles repeat each feature page's role rule (#2104). This feeds the same capability sets to each feature's
 * own access helper and to `clubToolRoleAllows`, so the two cannot drift apart. Master Guide, messages and the calendar
 * have no async helper: their pages test the pure rules below (the calendar page lets every active club role in).
 */
const bools = [true, false] as const;
const sets: ClubToolCapabilities[] = [
  clubCapabilities("DIRECTOR"), clubCapabilities("DEPUTY"), clubCapabilities("REGISTRAR"), clubCapabilities("REPORTER"),
  ...bools.flatMap((editProfile) => bools.flatMap((guardians) => bools.flatMap((seeBirthDates) => bools.map((roster) => ({ editProfile, guardians, seeBirthDates, roster }))))),
];

describe("Club tools rules match each feature's own rule", () => {
  it.each(sets.map((capabilities, index) => [index, capabilities] as const))("capability set %#", async (_index, caps) => {
    expect(clubToolRoleAllows("roster-health-flags", caps)).toBe(await rosterHealthAvailable("club-1", caps));
    expect(clubToolRoleAllows("completion-certificates", caps)).toBe(await clubCertificatesAvailable("club-1", caps));
    expect(clubToolRoleAllows("fill-in-letters", caps)).toBe(await clubLettersAvailable("club-1", caps));
    expect(clubToolRoleAllows("club-units", caps)).toBe(await clubUnitsAvailable("club-1", caps));
    expect(clubToolRoleAllows("roster-charts", caps)).toBe(await rosterChartsAvailable("club-1", caps));
    expect(clubToolRoleAllows("staff-training-records", caps)).toBe(await staffTrainingAvailable("club-1", caps));
    expect(clubToolRoleAllows("master-guide-tracking", caps)).toBe(canManageMasterGuide(caps));
    expect(clubToolRoleAllows("club-messages", caps)).toBe(caps.guardians && canSendClubMessages(caps));
    expect(clubToolRoleAllows("club-calendar", caps)).toBe(true);
    // The Card payments page opens for the roles that can edit the club profile (loadClubCardPaymentsPage).
    expect(clubToolRoleAllows("card-payments", caps)).toBe(caps.editProfile);
    expect(clubToolRoleAllows("club-ledger", caps)).toBe(await clubLedgerAvailable("club-1", caps));
    expect(clubToolRoleAllows("club-equipment", caps)).toBe(await clubEquipmentAvailable("club-1", caps));
    expect(clubToolRoleAllows("club-unit-scoring", caps)).toBe(await clubUnitScoringAvailable("club-1", caps));
    expect(clubToolRoleAllows("club-documents", caps)).toBe(await clubDocumentsAvailable("club-1", caps));
    expect(clubToolRoleAllows("club-quizzes", caps)).toBe(await clubQuizzesAvailable("club-1", caps));
    expect(clubToolRoleAllows("club-courses", caps)).toBe(canManageClubCourses(caps));
  });
});
