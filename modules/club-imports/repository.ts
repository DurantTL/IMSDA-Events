import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { refreshBackgroundCheckMatchesSafely } from "@/modules/background-checks/refresh-after-write";
import { requireMayHandOutClubRoles } from "@/modules/access/union-role-limits";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { rosterClassProblem, rosterIsTltFor } from "@/modules/club-rosters/domain";
import {
  churchStem,
  clubMatchNames,
  clubYearChoices,
  importPersonKey,
  importScope,
  scopeClubYear,
  suggestChurches,
  type ClubImportDraft,
  type ClubImportKind,
  type ImportedYears,
  type ImportSkipReason,
} from "@/modules/club-imports/domain";
import type { ClubImportItem } from "@/modules/club-imports/schemas";
import { SPONSOR_ORGANIZATION_TYPES, canSponsorClub, normalizeOrganizationName } from "@/modules/organizations/domain";
import { listSimilarClubCandidates } from "@/modules/organizations/repository";
import { clubNameKey, namesAreClose, shownMatches, similarClubMatches } from "@/modules/organizations/similar-clubs";
import { formatPersonName } from "@/lib/person-name";

/**
 * Club import storage (#376). The export itself is never stored: the preview
 * is computed and returned, and the confirm step receives only what the
 * administrator kept. Each club imports in its own transaction, so one bad
 * row never blocks the rest. Audit entries carry counts, never names.
 */

/** What the preview needs to know about the directory: church matches, existing clubs, earlier imports. */
export async function annotateImportDrafts(drafts: ClubImportDraft[]) {
  const prisma = getPrisma();
  const [churches, clubs, identities] = await Promise.all([
    // A church, company or group may sponsor a club (#822).
    prisma.organization.findMany({ where: { type: { in: [...SPONSOR_ORGANIZATION_TYPES] }, isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, normalizedName: true, type: true, city: true, state: true } }),
    // The same order the confirm step uses, so a name shared by two clubs resolves to the same one in both.
    prisma.organization.findMany({ where: { type: "CLUB", guestEventId: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, name: true, normalizedName: true, isActive: true, parentOrganizationId: true } }),
    // Only form 89 entries are Fluent Forms identities. A club-list row's number ("1", "2") must never match one.
    prisma.externalIdentity.findMany({
      where: { provider: "FLUENT_FORMS", externalId: { in: drafts.filter((draft) => draft.kind === "REGISTRATION").map((draft) => draft.entryId) } },
      select: { externalId: true, providerScope: true, organization: { select: { id: true, name: true } } },
    }),
  ]);
  // Near matches for club-list rows (#1031's rules, the same as Pending teams): only read when the file has list rows.
  const similarCandidates = drafts.some((draft) => draft.kind === "CLUB_LIST") ? await listSimilarClubCandidates(prisma) : [];
  type Sponsor = (typeof churches)[number];
  // An exact name match comes first; a church wins an exact tie with a company or group.
  const sponsorsByName = new Map<string, Sponsor[]>();
  const sponsorsByStem = new Map<string, Sponsor[]>();
  for (const church of churches) {
    const name = church.normalizedName || normalizeOrganizationName(church.name);
    sponsorsByName.set(name, [...(sponsorsByName.get(name) ?? []), church]);
    const stem = churchStem(church.name);
    if (stem) sponsorsByStem.set(stem, [...(sponsorsByStem.get(stem) ?? []), church]);
  }
  const matchSponsor = (typedName: string): Sponsor | null => {
    const exact = sponsorsByName.get(normalizeOrganizationName(typedName));
    if (exact) {
      if (exact.length === 1) return exact[0]!;
      const exactChurches = exact.filter((sponsor) => sponsor.type === "CHURCH");
      return exactChurches.length === 1 ? exactChurches[0]! : null;
    }
    // Two sponsors sharing a stem are ambiguous: leave the choice to staff rather than letting the first win.
    const sharing = sponsorsByStem.get(churchStem(typedName));
    return sharing?.length === 1 ? sharing[0]! : null;
  };
  const clubByName = new Map(clubs.map((club) => [club.normalizedName, club]));
  // Club-list rows (#1038) are found by their own name or any older name on the sheet.
  // Exact for now; the near-duplicate check from #1031 plugs in here (see `clubMatchNames`).
  // The club's own name wins. Otherwise one older-name match is used, and more than one distinct club is ambiguous: the administrator picks.
  const clubsByNormalizedName = new Map<string, typeof clubs>();
  for (const club of clubs) clubsByNormalizedName.set(club.normalizedName, [...(clubsByNormalizedName.get(club.normalizedName) ?? []), club]);
  const findClubs = (draft: ClubImportDraft) => {
    if (draft.kind !== "CLUB_LIST") {
      const club = clubByName.get(normalizeOrganizationName(draft.clubName)) ?? null;
      return { club, ambiguous: [] as typeof clubs };
    }
    const [own, ...older] = clubMatchNames(draft.clubName, draft.namesOnSheet);
    const ownMatches = own === normalizeOrganizationName(draft.clubName) ? clubsByNormalizedName.get(own) : undefined;
    if (ownMatches?.length) return { club: ownMatches[0]!, ambiguous: [] as typeof clubs };
    const found = new Map<string, (typeof clubs)[number]>();
    for (const name of own === normalizeOrganizationName(draft.clubName) ? older : [own, ...older]) {
      for (const club of clubsByNormalizedName.get(name) ?? []) found.set(club.id, club);
    }
    const distinct = [...found.values()];
    return distinct.length === 1 ? { club: distinct[0]!, ambiguous: [] as typeof clubs } : { club: null, ambiguous: distinct };
  };

  return {
    churches,
    clubYearChoices: clubYearChoices(),
    drafts: drafts.map((draft) => {
      // Every club year this entry was imported into, so changing the year in
      // the preview shows the right "already imported" state, and an import
      // in another year suggests moving it instead of importing again.
      const importedYears: ImportedYears = {};
      for (const identity of draft.kind === "REGISTRATION" ? identities : []) {
        const year = scopeClubYear(identity.providerScope);
        if (identity.externalId === draft.entryId && year && identity.organization) {
          importedYears[year] = { id: identity.organization.id, name: identity.organization.name };
        }
      }
      const { club, ambiguous } = findClubs(draft);
      if (draft.kind === "CLUB_LIST") {
        const suggestion = suggestChurches(draft.churchHint, draft.state, churches, draft.sponsoringChurchId);
        // An existing club is already linked; otherwise list the clubs that could be this one.
        const suggested = churches.find((church) => church.id === suggestion.churchId);
        const possibleMatches = club || ambiguous.length > 0
          ? []
          : shownMatches(similarClubMatches(draft.clubName, { sponsorId: suggestion.churchId, city: suggested?.city ?? null, state: suggested?.state ?? null }, similarCandidates))
            .map((match) => ({
              id: match.id, name: match.name, isActive: match.isActive, sponsorName: match.sponsorName, city: match.city, kind: match.kind,
              // A club that only shares the church, under an unrelated name, is shown but does not hold the row back.
              nameBased: match.kind === "SAME_NAME" || !match.sameSponsor || namesAreClose(clubNameKey(draft.clubName), clubNameKey(match.name)),
            }));
        return {
          ...draft,
          churchId: suggestion.churchId,
          newChurchName: "",
          churchSuggestion: suggestion,
          possibleMatches,
          importedYears,
          ambiguousClubs: ambiguous.map((candidate) => ({ id: candidate.id, name: candidate.name, isActive: candidate.isActive, hasSponsoringChurch: Boolean(candidate.parentOrganizationId), sponsorId: candidate.parentOrganizationId })),
          existingClub: club
            ? { id: club.id, name: club.name, isActive: club.isActive, hasSponsoringChurch: Boolean(club.parentOrganizationId), sponsorId: club.parentOrganizationId }
            : null,
        };
      }
      const church = matchSponsor(draft.churchName);
      return {
        ...draft,
        churchId: church?.id ?? null,
        newChurchName: church ? "" : draft.churchName,
        churchSuggestion: null as ReturnType<typeof suggestChurches> | null,
        possibleMatches: [] as Array<{ id: string; name: string; isActive: boolean; sponsorName: string | null; city: string | null; kind: "SAME_NAME" | "SIMILAR_NAME"; nameBased: boolean }>,
        ambiguousClubs: [] as Array<{ id: string; name: string; isActive: boolean; hasSponsoringChurch: boolean; sponsorId: string | null }>,
        importedYears,
        existingClub: club
          ? { id: club.id, name: club.name, isActive: club.isActive, hasSponsoringChurch: Boolean(club.parentOrganizationId), sponsorId: club.parentOrganizationId }
          : null,
      };
    }),
  };
}

export type AnnotatedImportDraft = Awaited<ReturnType<typeof annotateImportDrafts>>["drafts"][number];

export type ClubImportResult = {
  sourceKey: string;
  clubName: string;
  clubYear: string;
  /** SKIPPED: a club-list row with no church, or one the administrator skipped. Nothing was created. */
  status: "IMPORTED" | "ALREADY_IMPORTED" | "FAILED" | "SKIPPED";
  kind: ClubImportKind;
  message: string;
  organizationId: string | null;
  membersAdded: number;
  membersSkipped: number;
  /** Who was not added and why, so a missing member is never silent (#541). Shown to the administrator only; never audited. */
  skipped: Array<{ name: string; reason: ImportSkipReason }>;
  invitesCreated: number;
};

class ImportRefused extends Error {}

/**
 * One club-list row (#1038): the club only. No roster year, no people, no
 * invites, no external identity. An existing club (found by its name or an
 * older name) is linked and left as it is, unless the row picks a church and
 * "update church" is ticked. Running it again finds the club it made, so
 * confirming twice creates nothing new. The audit records ids and counts.
 */
async function importListedClub(item: ClubImportItem, actorUserId: string): Promise<ClubImportResult> {
  const base = { sourceKey: item.sourceKey, kind: item.kind, clubName: item.clubName, clubYear: item.clubYear, membersAdded: 0, membersSkipped: 0, skipped: [], invitesCreated: 0 };
  const prisma = getPrisma();
  try {
    return await prisma.$transaction(async (tx) => {
      const names = clubMatchNames(item.clubName, item.matchNames);
      // Two confirms of the same club at once would both see "no club" and both create one. Serialize on each
      // name (sorted, so two requests never lock in opposite orders), then look.
      for (const name of [...names].sort()) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`club-list-import:${name}`}, 0))`;
      }
      // The #1031 near-duplicate check plugs in here; until then, exact normalized names. The own name wins.
      const ownName = normalizeOrganizationName(item.clubName);
      let club = await tx.organization.findFirst({ where: { type: "CLUB", guestEventId: null, normalizedName: ownName }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, parentOrganizationId: true } });
      if (!club) {
        const older = await tx.organization.findMany({ where: { type: "CLUB", guestEventId: null, normalizedName: { in: names.filter((name) => name !== ownName) } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, parentOrganizationId: true } });
        const picked = item.existingClubId ? older.find((candidate) => candidate.id === item.existingClubId) : undefined;
        club = picked ?? (older.length === 1 ? older[0]! : null);
        if (!picked && older.length > 1) throw new ImportRefused("More than one club in the directory matches this name. Preview the file again and pick the club.");
      }
      // What the administrator saw must be what is confirmed.
      if ((club?.id ?? null) !== item.existingClubId) {
        throw new ImportRefused("This club is already in the directory, or the directory changed since the preview. Nothing was changed; preview the file again to see it.");
      }

      if (club) {
        let churchUpdated = false;
        const previousParentId = club.parentOrganizationId;
        if (item.updateChurch && item.churchId && item.churchId !== club.parentOrganizationId) {
          const church = await tx.organization.findUnique({ where: { id: item.churchId }, select: { type: true, isActive: true } });
          if (!canSponsorClub(church)) throw new ImportRefused("The chosen church or company is no longer available.");
          await tx.organization.update({ where: { id: club.id }, data: { parentOrganizationId: item.churchId } });
          churchUpdated = true;
        }
        if (churchUpdated) {
          await writeAuditLog({
            actorUserId,
            action: "CLUB_IMPORTED",
            entityType: "Organization",
            entityId: club.id,
            summary: "Changed an existing club's church from the club list.",
            metadata: { organizationId: club.id, sourceKey: item.sourceKey, clubCreated: false, churchUpdated: true, previousParentOrganizationId: previousParentId, parentOrganizationId: item.churchId, membersAdded: 0, invitesCreated: 0 },
          }, tx);
        }
        return {
          ...base,
          status: "ALREADY_IMPORTED" as const,
          message: churchUpdated ? "Already in the directory. Its church was updated." : "Already in the directory. Nothing was changed.",
          organizationId: club.id,
        };
      }

      if (!item.churchId) {
        return { ...base, status: "SKIPPED" as const, message: "No church was chosen, so this club was not created.", organizationId: null };
      }
      const church = await tx.organization.findUnique({ where: { id: item.churchId }, select: { type: true, isActive: true } });
      if (!canSponsorClub(church)) throw new ImportRefused("The chosen church or company is no longer available.");
      const created = await tx.organization.create({
        data: { type: "CLUB", name: item.clubName, normalizedName: normalizeOrganizationName(item.clubName), parentOrganizationId: item.churchId, isActive: item.isActive },
        select: { id: true },
      });
      await writeAuditLog({
        actorUserId,
        action: "CLUB_IMPORTED",
        entityType: "Organization",
        entityId: created.id,
        summary: "Imported a club from the club list.",
        metadata: { organizationId: created.id, sourceKey: item.sourceKey, clubCreated: true, churchCreated: false, membersAdded: 0, membersSkipped: 0, invitesCreated: 0 },
      }, tx);
      return { ...base, status: "IMPORTED" as const, message: "Club created.", organizationId: created.id };
    });
  } catch (error) {
    if (error instanceof ImportRefused) return { ...base, status: "FAILED", message: error.message, organizationId: null };
    throw error;
  }
}

async function importOne(item: ClubImportItem, actorUserId: string, now: Date): Promise<ClubImportResult> {
  if (item.kind === "CLUB_LIST") return importListedClub(item, actorUserId);
  const scope = importScope(item.clubYear);
  const base = { sourceKey: item.sourceKey, kind: item.kind, clubName: item.clubName, clubYear: item.clubYear, membersAdded: 0, membersSkipped: 0, skipped: [], invitesCreated: 0 };
  const prisma = getPrisma();

  if (!clubYearChoices(now).includes(item.clubYear)) {
    return { ...base, status: "FAILED", message: `${item.clubYear} isn't a club year this import can target. Choose the previous, current, or next club year.`, organizationId: null };
  }

  const earlier = await prisma.externalIdentity.findUnique({
    where: { provider_providerScope_externalId: { provider: "FLUENT_FORMS", providerScope: scope, externalId: item.entryId } },
    select: { organizationId: true },
  });
  if (earlier) {
    return { ...base, status: "ALREADY_IMPORTED", message: `This registration was already imported for ${item.clubYear}. Nothing was changed.`, organizationId: earlier.organizationId };
  }

  const addedPersonIds: string[] = [];
  try {
    const result = await prisma.$transaction(async (tx) => {
      const normalizedName = normalizeOrganizationName(item.clubName);
      let club = await tx.organization.findFirst({ where: { type: "CLUB", guestEventId: null, normalizedName }, select: { id: true, isActive: true, parentOrganizationId: true } });
      if (club && !club.isActive) throw new ImportRefused("A club with that name is inactive. Reactivate it first, or give the import another name.");

      // Every club has a sponsoring church or company; church-billed events invoice it.
      // An existing club keeps the church it has, so a choice here is only
      // used (or created) for a new club or one without a church yet.
      let churchId: string | null = null;
      let churchCreated = false;
      if (!club?.parentOrganizationId) {
        if (item.churchId) {
          const church = await tx.organization.findUnique({ where: { id: item.churchId }, select: { type: true, isActive: true } });
          if (!canSponsorClub(church)) throw new ImportRefused("The chosen church or company is no longer available.");
          churchId = item.churchId;
        } else if (item.newChurchName) {
          const churchName = normalizeOrganizationName(item.newChurchName);
          // A name that is already a church, company or group links to it rather than adding a church of the same name. An active match wins, and a church wins a tie (enum order puts CHURCH first).
          const existing = await tx.organization.findFirst({ where: { type: { in: [...SPONSOR_ORGANIZATION_TYPES] }, normalizedName: churchName }, orderBy: [{ isActive: "desc" }, { type: "asc" }, { name: "asc" }], select: { id: true, isActive: true } });
          if (existing && !existing.isActive) throw new ImportRefused("A church or company with that name is inactive. Reactivate it or choose another.");
          if (existing) {
            churchId = existing.id;
          } else {
            const church = await tx.organization.create({ data: { type: "CHURCH", name: item.newChurchName, normalizedName: churchName }, select: { id: true } });
            churchId = church.id;
            churchCreated = true;
          }
        }
        if (!churchId) throw new ImportRefused("Choose or create the club's sponsoring church or company before importing.");
      }

      const clubCreated = !club;
      if (!club) {
        club = await tx.organization.create({
          data: { type: "CLUB", name: item.clubName, normalizedName, parentOrganizationId: churchId },
          select: { id: true, isActive: true, parentOrganizationId: true },
        });
      } else if (!club.parentOrganizationId) {
        await tx.organization.update({ where: { id: club.id }, data: { parentOrganizationId: churchId } });
      }

      const yearImport = await tx.externalIdentity.findUnique({
        where: { organizationId_provider_providerScope: { organizationId: club.id, provider: "FLUENT_FORMS", providerScope: scope } },
        select: { id: true },
      });
      // One import per club per club year. A corrected second registration is
      // not merged: staff add the missing people by hand or move the earlier import to
      // another year (#541).
      if (yearImport) {
        throw new ImportRefused(`This club already has a ${item.clubYear} import. Add the missing people on the roster, or move the earlier import to another year.`);
      }
      await tx.externalIdentity.create({
        data: {
          organizationId: club.id,
          provider: "FLUENT_FORMS",
          providerScope: scope,
          externalId: item.entryId,
          displayLabel: `Yearly club registration, ${item.clubYear}`,
          lastVerifiedAt: now,
        },
      });

      // This form lists Pathfinder classes; a club whose kind is Adventurer takes only its own (#841).
      const clubKind = item.people.some((person) => person.classLevel || person.isTlt)
        ? (await tx.organization.findUnique({ where: { id: club.id }, select: { clubKind: true } }))?.clubKind
        : undefined;
      const classProblems = item.people.filter((person) => rosterClassProblem(clubKind, person)).length;
      if (classProblems > 0) {
        throw new ImportRefused(`This club is an Adventurer club, and ${classProblems} ${classProblems === 1 ? "person has" : "people have"} a Pathfinder class or TLT in the preview. Set them to None and import again.`);
      }

      const existing = await tx.clubRosterMember.findMany({
        where: { organizationId: club.id, clubYear: item.clubYear, status: { not: "REMOVED" } },
        select: { attendeeType: true, person: { select: { firstName: true, lastName: true } } },
      });
      const onRoster = new Set(existing.filter((row) => row.person).map((row) => importPersonKey({ attendeeType: row.attendeeType, ...row.person! })));
      const inThisRegistration = new Set<string>();
      const skipped: ClubImportResult["skipped"] = [];
      let membersAdded = 0;
      let membersSkipped = 0;
      for (const person of item.people) {
        const key = importPersonKey(person);
        const name = formatPersonName(person);
        if (onRoster.has(key)) {
          membersSkipped += 1;
          skipped.push({ name, reason: "ALREADY_ON_ROSTER" });
          continue;
        }
        if (inThisRegistration.has(key) && !person.keepBoth) {
          membersSkipped += 1;
          skipped.push({ name, reason: "DUPLICATE_IN_REGISTRATION" });
          continue;
        }
        inThisRegistration.add(key);
        const created = await tx.person.create({ data: { firstName: person.firstName, lastName: person.lastName }, select: { id: true } });
        addedPersonIds.push(created.id);
        await tx.clubRosterMember.create({
          data: {
            organizationId: club.id,
            clubYear: item.clubYear,
            personId: created.id,
            attendeeType: person.attendeeType,
            role: person.role,
            classLevel: person.classLevel,
            isTlt: rosterIsTltFor(person.attendeeType, person.isTlt),
            reportedAge: person.reportedAge,
            source: "IMPORT",
          },
        });
        membersAdded += 1;
      }

      let invitesCreated = 0;
      for (const invite of item.invites) {
        const open = await tx.clubInvite.findFirst({
          where: { organizationId: club.id, email: invite.email, status: { in: ["PENDING", "SENT"] } },
          select: { id: true },
        });
        const grant = await tx.clubDirectorGrant.findFirst({
          where: {
            organizationId: club.id,
            revokedAt: null,
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
            attendeeAccount: { email: invite.email },
          },
          select: { id: true },
        });
        if (open || grant) continue;
        await tx.clubInvite.create({
          data: { organizationId: club.id, email: invite.email, name: invite.name, role: invite.role, source: "IMPORT", createdByUserId: actorUserId },
        });
        invitesCreated += 1;
      }

      await writeAuditLog({
        actorUserId,
        action: "CLUB_IMPORTED",
        entityType: "Organization",
        entityId: club.id,
        summary: clubCreated ? "Imported a club from the yearly registration form." : "Imported a yearly registration into an existing club.",
        metadata: {
          organizationId: club.id,
          sourceKey: item.sourceKey,
          clubYear: item.clubYear,
          clubCreated,
          churchCreated,
          membersAdded,
          membersSkipped,
          invitesCreated,
        },
      }, tx);

      return {
        ...base,
        status: "IMPORTED" as const,
        message: clubCreated ? "Club created." : "Added to the existing club.",
        organizationId: club.id,
        membersAdded,
        membersSkipped,
        skipped,
        invitesCreated,
      };
    });
    // #527: imported roster adults on the Sterling Volunteers list are matched after commit; best effort.
    await refreshBackgroundCheckMatchesSafely(addedPersonIds);
    return result;
  } catch (error) {
    if (error instanceof ImportRefused) return { ...base, status: "FAILED", message: error.message, organizationId: null };
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { ...base, status: "ALREADY_IMPORTED", message: "This registration was imported at the same moment by another request.", organizationId: null };
    }
    throw error;
  }
}

export async function importClubs(items: ClubImportItem[], actorUserId: string, now = new Date()) {
  // An import row can carry director and deputy invites (#2365): refused as a whole, before anything is written.
  if (items.some((item) => item.invites.length > 0)) await requireMayHandOutClubRoles(actorUserId);
  const results: ClubImportResult[] = [];
  for (const item of items) results.push(await importOne(item, actorUserId, now));
  return results;
}
