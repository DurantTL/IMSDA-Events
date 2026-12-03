import "server-only";

import { logWarn } from "@/lib/logger";

import { randomInt } from "node:crypto";

import { getPrisma } from "@/lib/prisma";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { writeAuditLog } from "@/modules/audit/audit-service";
import {
  CLUB_AWARDS_PRINT_MAX,
  ISSUED_CLUB_AWARDS_LIST_MAX,
  clubAwardActiveKey,
  clubAwardRefId,
  type ClubAwardClubOption,
  type ClubAwardInput,
  type IssuedClubAwardRow,
} from "@/modules/club-certificates/club-award-domain";
import { generateCertificateCode } from "@/modules/club-certificates/domain";
import { CODE_ATTEMPTS, CertificateRecordError, isUniqueViolation } from "@/modules/club-certificates/repository";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { getPlatformSettings } from "@/modules/system-admin/platform-settings";

/** The staff member asking: a signed-in user, never taken from the request. */
export type ClubAwardStaff = Parameters<typeof hasClubsAdministration>[0];

/**
 * Who may issue a conference certificate for a whole club (#2052): a system administrator or an active Clubs Administrator,
 * read fresh from the database. Club directors, deputies, Area Coordinators and other staff may not. One check for the
 * page, the print page and the withdraw route.
 */
export async function canIssueClubAwards(staff: ClubAwardStaff | null | undefined): Promise<boolean> {
  if (!staff) return false;
  return hasClubsAdministration(staff);
}

export type ClubAwardPage = { clubs: ClubAwardClubOption[]; issued: { total: number; rows: IssuedClubAwardRow[] } };

/** The clubs to pick from and the issued award certificates, or null when this person may not issue them. */
export async function loadClubAwardPage(staff: ClubAwardStaff | null | undefined): Promise<ClubAwardPage | null> {
  if (!(await canIssueClubAwards(staff))) return null;
  const prisma = getPrisma();
  const where = { kind: "CLUB_AWARD" as const };
  const [clubs, total, rows] = await Promise.all([
    prisma.organization.findMany({ where: conferenceClubWhere(), orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true, city: true } }),
    prisma.clubCertificate.count({ where }),
    prisma.clubCertificate.findMany({
      where,
      orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
      take: ISSUED_CLUB_AWARDS_LIST_MAX,
      select: { id: true, code: true, clubName: true, title: true, completedOn: true, issuedAt: true, voidedAt: true },
    }),
  ]);
  return {
    clubs,
    issued: {
      total,
      rows: rows.map((row) => ({ id: row.id, code: row.code, clubName: row.clubName, awardName: row.title, awardDate: row.completedOn, issuedAt: row.issuedAt.toISOString(), voidedAt: row.voidedAt ? row.voidedAt.toISOString() : null })),
    },
  };
}

/** What is shown for the certificate: a reprint shows the stored award name and club name, so the paper and the check page agree. The number is null until it is recorded. */
export type ClubAwardSheet = { organizationId: string; clubName: string; clubKind: string | null; awardName: string; code: string | null };
export type ClubAwardSheets = { conferenceName: string; awardDate: string; sheets: ClubAwardSheet[] };

type AwardClub = { id: string; name: string; clubKind: string | null };
type StoredAward = { activeKey: string | null; code: string; title: string | null; clubName: string | null };

/** Each picked club that is an active conference club, in the order picked; anything else picked (a church, an inactive or made-up club) is dropped without a word. */
async function pickedClubs(input: ClubAwardInput): Promise<AwardClub[]> {
  const found = await getPrisma().organization.findMany({
    where: { ...conferenceClubWhere(), id: { in: input.clubIds.slice(0, CLUB_AWARDS_PRINT_MAX) } },
    select: { id: true, name: true, clubKind: true },
  });
  const byId = new Map(found.map((club) => [club.id, club]));
  return input.clubIds.flatMap((id) => { const club = byId.get(id); return club ? [club] : []; });
}

const awardKeyOf = (input: ClubAwardInput, organizationId: string) => clubAwardActiveKey({ organizationId, awardName: input.awardName, awardDate: input.awardDate });

async function storedAwards(input: ClubAwardInput, clubs: AwardClub[]): Promise<Map<string, StoredAward>> {
  const existing = clubs.length === 0 ? [] : await getPrisma().clubCertificate.findMany({ where: { activeKey: { in: clubs.map((club) => awardKeyOf(input, club.id)) } }, select: { activeKey: true, code: true, title: true, clubName: true } });
  return new Map(existing.flatMap((row) => (row.activeKey ? [[row.activeKey, row] as const] : [])));
}

/**
 * The award certificates to show before anything is recorded (read only): each picked club that is an active conference
 * club. One already recorded for the same club, award and date shows the stored names and its number (a withdrawn one is
 * never reused); the rest show no number. Null when this person may not issue them.
 */
export async function loadClubAwardPreview(staff: ClubAwardStaff | null | undefined, input: ClubAwardInput): Promise<ClubAwardSheets | null> {
  if (!staff || !(await canIssueClubAwards(staff))) return null;
  const clubs = await pickedClubs(input);
  const recordByKey = await storedAwards(input, clubs);
  const sheets = clubs.map((club): ClubAwardSheet => {
    const recorded = recordByKey.get(awardKeyOf(input, club.id));
    return { organizationId: club.id, clubName: recorded?.clubName ?? club.name, clubKind: club.clubKind ?? null, awardName: recorded?.title ?? input.awardName, code: recorded?.code ?? null };
  });
  const settings = await getPlatformSettings();
  return { conferenceName: settings.organizationName, awardDate: input.awardDate, sheets };
}

/**
 * Records the award certificates, only when asked (the "Record and print" button): each picked club that is an active
 * conference club gets a verification number, or keeps the one it already has for the same club, award and date, so
 * asking twice records once. Null when this person may not issue them.
 */
export async function recordClubAwardSheets(staff: ClubAwardStaff | null | undefined, input: ClubAwardInput): Promise<ClubAwardSheets | null> {
  if (!staff || !(await canIssueClubAwards(staff))) return null;
  const prisma = getPrisma();
  const clubs = await pickedClubs(input);
  const recordByKey = await storedAwards(input, clubs);
  const createdIds: string[] = [];
  const sheets: ClubAwardSheet[] = [];
  // Rows made before a failure are still audited, so every recorded certificate has its entry.
  let recordFailed = false;
  try {
    for (const club of clubs) {
      const activeKey = awardKeyOf(input, club.id);
      const recorded = recordByKey.get(activeKey);
      let code = recorded?.code;
      let awardName = recorded?.title ?? input.awardName;
      let clubName = recorded?.clubName ?? club.name;
      for (let attempt = 0; !code && attempt < CODE_ATTEMPTS; attempt += 1) {
        try {
          const created = await prisma.clubCertificate.create({
            data: {
              code: generateCertificateCode(randomInt),
              organizationId: club.id,
              personId: null,
              kind: "CLUB_AWARD",
              refId: clubAwardRefId(input.awardName),
              title: input.awardName,
              completedOn: input.awardDate,
              clubName: club.name,
              activeKey,
              issuedByUserId: staff.id,
            },
            select: { id: true, code: true },
          });
          createdIds.push(created.id);
          code = created.code;
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          // Either another record made this certificate first (use theirs) or the number collided (draw another).
          const winner = await prisma.clubCertificate.findUnique({ where: { activeKey }, select: { code: true, title: true, clubName: true } });
          if (winner) { code = winner.code; awardName = winner.title ?? awardName; clubName = winner.clubName ?? clubName; }
        }
      }
      if (!code) throw new CertificateRecordError();
      sheets.push({ organizationId: club.id, clubName, clubKind: club.clubKind ?? null, awardName, code });
    }
  } catch (error) {
    recordFailed = true;
    throw error;
  } finally {
    if (createdIds.length > 0) {
      // Rows created before a failure still get their audit entry; a failed audit never hides the original error.
      try {
        await writeAuditLog({
          actorUserId: staff.id,
          action: "CLUB_AWARD_CERTIFICATES_ISSUED",
          entityType: "ClubCertificate",
          entityId: createdIds[0],
          summary: `Printed ${createdIds.length} club award ${createdIds.length === 1 ? "certificate" : "certificates"}.`,
          metadata: { certificateIds: createdIds, count: createdIds.length, awardDate: input.awardDate },
        });
      } catch (auditError) {
        if (!recordFailed) throw auditError;
        logWarn("The audit entry for recorded certificates could not be written.", { error: auditError instanceof Error ? auditError.message : "unknown" });
      }
    }
  }
  const settings = await getPlatformSettings();
  return { conferenceName: settings.organizationName, awardDate: input.awardDate, sheets };
}

/**
 * Withdraws one valid club award certificate: the row stays as history, its key is freed, and the check page then says it
 * is no longer valid. False (nothing changed) when this person may not issue them, or the id is not a valid club award
 * certificate (a club's own honor or class certificate included). Audited.
 */
export async function voidClubAwardCertificate(staff: ClubAwardStaff | null | undefined, certificateId: string, now = new Date()): Promise<boolean> {
  if (!staff || !(await canIssueClubAwards(staff))) return false;
  const result = await getPrisma().clubCertificate.updateMany({
    where: { id: certificateId, kind: "CLUB_AWARD", voidedAt: null },
    data: { voidedAt: now, activeKey: null, voidedByUserId: staff.id },
  });
  if (result.count === 0) return false;
  await writeAuditLog({
    actorUserId: staff.id,
    action: "CLUB_AWARD_CERTIFICATE_VOIDED",
    entityType: "ClubCertificate",
    entityId: certificateId,
    summary: "Withdrew a club award certificate.",
    metadata: { certificateId },
  });
  return true;
}
