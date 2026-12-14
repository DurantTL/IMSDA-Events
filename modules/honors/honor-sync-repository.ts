import "server-only";

import { Prisma, type PrismaClient } from "@prisma/client";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { normalizeHonorText } from "@/modules/honors/domain";
import {
  type HonorSyncPlan,
  planHonorSync,
  planRegionalSync,
  planRequirementSync,
  type RequirementSyncPlan,
  type SyncExistingHonor,
  type SyncProblem,
} from "@/modules/honors/honor-sync";

/**
 * The database half of the deploy-time honor sync (#2133). It reads what is
 * stored in a few batched queries, asks `honor-sync.ts` what to create or
 * fill, and writes only that: honors and facts in one transaction (all or
 * nothing, so a half-filled catalog is never left), then each requirement set
 * in a transaction of its own, so one set that loses a race with a staff
 * import is left alone and the rest still land.
 */

export type HonorSyncFiles = {
  /** `docs/reference/imports/honors.csv`, or null when the file is absent. */
  catalog: string | null;
  /** `prisma/seed-data/honors/honor-facts.csv`, or null when absent. */
  facts: string | null;
  /** `prisma/seed-data/honors/honor-requirements.csv`, or null when absent. */
  requirements: string | null;
  /** `prisma/seed-data/honors/regional-honors.csv`; absent or null adds no regional honors. */
  regional?: string | null;
};

export type HonorSyncResult = {
  honorsCreated: number;
  honorsFilled: number;
  honorsUnchanged: number;
  /** Regional honors added by this run (they are also counted in nothing else). */
  regionalCreated: number;
  requirementSetsCreated: number;
  requirementSetsKept: number;
  requirementSetsUnmatched: number;
  invalid: SyncProblem[];
  /** Requirement sets another process created for the same honor while the sync ran; left as they are. */
  raced: number;
};

const honorSelect = {
  id: true, code: true, name: true, catalogNumber: true, category: true,
  skillLevel: true, yearIntroduced: true, approvalAuthority: true, answerKeyUrl: true, kind: true,
} satisfies Prisma.HonorSelect;

async function listHonors(prisma: PrismaClient): Promise<SyncExistingHonor[]> {
  return prisma.honor.findMany({ select: honorSelect });
}

async function listCurrentSets(prisma: PrismaClient) {
  return prisma.requirementSet.findMany({
    where: { subject: "HONOR", retiredAt: null, honorId: { not: null } },
    select: { honorId: true, language: true },
  }).then((sets) => sets.map((set) => ({ honorId: set.honorId!, language: set.language })));
}

const FILL_BATCH = 100;

async function applyHonors(prisma: PrismaClient, plan: HonorSyncPlan) {
  let created = 0;
  if (plan.creates.length > 0) {
    // skipDuplicates: a staff import that adds the same code between the read and this write wins, and the sync leaves it.
    created = (await prisma.honor.createMany({
      data: plan.creates.map((create) => ({ ...create, normalizedName: normalizeHonorText(create.name) })),
      skipDuplicates: true,
    })).count;
  }
  // Fills go in transactions of about 100 honors, so a first production load is never one long transaction.
  for (let start = 0; start < plan.fills.length; start += FILL_BATCH) {
    await prisma.$transaction(async (tx) => {
      for (const fill of plan.fills.slice(start, start + FILL_BATCH)) {
        const { honorId, ...values } = fill;
        delete (values as { code?: string }).code;
        // The `null` / empty guards in the where clause make each fill a no-op if staff set the value after the read.
        for (const [key, value] of Object.entries(values)) {
          if (value === undefined) continue;
          const empty = key === "catalogNumber" ? { OR: [{ catalogNumber: null }, { catalogNumber: "" }] } : { [key]: null };
          await tx.honor.updateMany({ where: { id: honorId, ...empty }, data: { [key]: value } });
        }
      }
    }, { timeout: 60_000 });
  }
  return created;
}

async function applyRequirementSets(prisma: PrismaClient, plan: RequirementSyncPlan) {
  let created = 0;
  let raced = 0;
  for (const step of plan.adds) {
    const source = step.source!;
    try {
      await prisma.$transaction(async (tx) => {
        // A staff import that landed after the read already gave this honor a current set; leave it.
        const current = await tx.requirementSet.count({ where: { subject: "HONOR", honorId: step.honorId!, language: step.language, retiredAt: null } });
        if (current > 0) { raced += 1; return; }
        await tx.requirementSet.create({
          data: {
            subject: "HONOR",
            honorId: step.honorId!,
            language: step.language,
            retrievedOn: step.retrievedOn,
            sourceKey: source.key,
            sourceName: `${source.name}, ${source.publisher}`,
            sourceUrl: step.sourceUrl,
            license: source.license,
            licenseUrl: source.licenseUrl,
            requirements: {
              createMany: { data: step.lines.map((line, position) => ({ position, section: line.section, number: line.number, label: line.label, text: line.text })) },
            },
          },
        });
        created += 1;
      });
    } catch (error) {
      // The partial unique index (one current set per honor and language) refused a second one: someone else won the race.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") raced += 1;
      else throw error;
    }
  }
  return { created, raced };
}

/** Runs the whole sync against `prisma`. Throws on a database error; data problems are returned in `invalid`. */
export async function syncHonors(prisma: PrismaClient, files: HonorSyncFiles): Promise<HonorSyncResult> {
  const honorPlan = planHonorSync(files.catalog, files.facts, await listHonors(prisma));
  const honorsCreated = await applyHonors(prisma, honorPlan);

  // Regional honors come after the catalog, so a standard honor of the same name or code is never duplicated.
  const regionalPlan = planRegionalSync(files.regional ?? null, await listHonors(prisma));
  let regionalCreated = 0;
  if (regionalPlan.creates.length > 0) {
    regionalCreated = (await prisma.honor.createMany({
      data: regionalPlan.creates.map((create) => ({
        code: create.code,
        name: create.name,
        normalizedName: normalizeHonorText(create.name),
        approvalAuthority: create.approvalAuthority,
        sourceUrl: create.sourceUrl,
        kind: create.kind,
        catalogNumber: create.catalogNumber,
      })),
      skipDuplicates: true,
    })).count;
  }

  // Read again so honors created just now (with their ids) can take their requirement text.
  const honors = await listHonors(prisma);
  const requirementPlan = planRequirementSync(files.requirements, honors, await listCurrentSets(prisma));
  const { created, raced } = await applyRequirementSets(prisma, requirementPlan);

  if (honorsCreated > 0 || regionalCreated > 0 || honorPlan.fills.length > 0 || created > 0) {
    // A system entry (no acting user, shown as "System"): counts only, never the text.
    await writeAuditLog({
      action: "HONORS_SYNCED",
      entityType: "Honor",
      summary: `Deploy sync: ${honorsCreated} honors created, ${regionalCreated} regional honors created, ${honorPlan.fills.length} filled, ${created} requirement sets added.`,
      metadata: { honorsCreated, regionalCreated, honorsFilled: honorPlan.fills.length, requirementSetsCreated: created, invalid: honorPlan.problems.length + regionalPlan.problems.length + requirementPlan.problems.length },
    }, prisma);
  }

  return {
    honorsCreated,
    honorsFilled: honorPlan.fills.length,
    honorsUnchanged: honorPlan.unchanged,
    regionalCreated,
    requirementSetsCreated: created,
    requirementSetsKept: requirementPlan.kept + raced,
    requirementSetsUnmatched: requirementPlan.unmatched,
    invalid: [...honorPlan.problems, ...regionalPlan.problems, ...requirementPlan.problems],
    raced,
  };
}
