import "server-only";

import { getPrisma } from "@/lib/prisma";
import { formatPersonName } from "@/lib/person-name";
import { writeAuditLog } from "@/modules/audit/audit-service";
import {
  CLUB_DUES_CATEGORY,
  CLUB_DUES_MEMBER_TYPES,
  buildClubDuesView,
  buildYearEndSummary,
  clubYearStartingIn,
  defaultSummaryClubYear,
  isClubYear,
  parseClubYear,
  receiptNumber,
  type ClubDuesMemberType,
  type ClubDuesRates,
  type ClubDuesView,
  type YearEndSummary,
} from "@/modules/club-ledger/dues-domain";
import {
  conferenceToday,
  conferenceYear,
  parseLedgerYear,
  type ClubLedgerKind,
  type LedgerRow,
} from "@/modules/club-ledger/domain";
import {
  ClubLedgerError,
  LEDGER_ROW_SELECT,
  actorFields,
  auditActor,
  clubLedgerAvailable,
  guardWrite,
  type ClubLedgerActor,
} from "@/modules/club-ledger/repository";
import type { ClubDuesMemberAmountInput, ClubDuesPaymentInput, ClubDuesSettingInput } from "@/modules/club-ledger/schemas";
import { clubYearFor, clubYearOptions } from "@/modules/club-rosters/domain";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * Dues, receipts and the year-end summary for the optional club ledger (#1693, piece 2). The same rules as the ledger: the
 * callers have checked the club role, every read also needs the feature switched on, every write needs the director or
 * deputy capability again, and only this club's rows are read or changed. A payment is one ledger line linked to the
 * member, so the ledger stays the one source of truth. Audits hold ids, the kind and amounts only, never a name, a check
 * number or a reason.
 */

type Capabilities = Pick<ClubCapabilities, "editProfile">;

const typeColumns = {
  YOUTH: "youthAmountCents",
  STAFF: "staffAmountCents",
  ADULT: "adultAmountCents",
  UNDERAGE: "underageAmountCents",
} as const satisfies Record<ClubDuesMemberType, string>;

/** The dues page's data: the club year's view, today's conference date (the payment form starts on it) and the club years to pick from. */
export type ClubDuesPageView = ClubDuesView & { today: string; clubYearChoices: string[] };

/** The view for one club year, with no access check: the caller has made it. */
async function readDues(organizationId: string, clubYear: string): Promise<ClubDuesView> {
  const prisma = getPrisma();
  const [setting, members] = await Promise.all([
    prisma.clubDuesSetting.findUnique({ where: { organizationId_clubYear: { organizationId, clubYear } } }),
    prisma.clubRosterMember.findMany({
      // The active roster, plus anyone else who has paid this year (so the totals match the ledger).
      where: { organizationId, clubYear, personId: { not: null }, OR: [{ status: "ACTIVE" }, { ledgerDuesPayments: { some: { voidedAt: null, kind: "INCOME" } } }] },
      select: { id: true, attendeeType: true, status: true, person: { select: { firstName: true, lastName: true } }, duesAmount: { select: { amountCents: true } } },
    }),
  ]);
  const ids = members.map((member) => member.id);
  const payments = ids.length === 0 ? [] : await prisma.clubLedgerEntry.findMany({
    where: { organizationId, kind: "INCOME", duesRosterMemberId: { in: ids } },
    select: { id: true, duesRosterMemberId: true, amountCents: true, occurredOn: true, paymentMethod: true, checkNumber: true, voidedAt: true, createdAt: true },
  });
  const rates: ClubDuesRates | null = setting
    ? {
      defaultAmountCents: setting.defaultAmountCents,
      byType: Object.fromEntries(CLUB_DUES_MEMBER_TYPES.flatMap((type) => {
        const cents = setting[typeColumns[type]];
        return cents === null || cents === undefined ? [] : [[type, cents]];
      })),
    }
    : null;
  return buildClubDuesView(
    clubYear,
    rates,
    members.map((member) => ({
      id: member.id,
      firstName: member.person?.firstName ?? "",
      lastName: member.person?.lastName ?? "",
      attendeeType: member.attendeeType,
      overrideCents: member.duesAmount?.amountCents ?? null,
      active: member.status === "ACTIVE",
    })),
    payments.flatMap((payment) => payment.duesRosterMemberId ? [{
      entryId: payment.id,
      rosterMemberId: payment.duesRosterMemberId,
      amountCents: payment.amountCents,
      occurredOn: payment.occurredOn,
      method: payment.paymentMethod,
      checkNumber: payment.checkNumber,
      voidedAt: payment.voidedAt,
      createdAt: payment.createdAt,
    }] : []),
  );
}

/** The club year's dues (the current club year when none is chosen), or null when this viewer or club cannot use the ledger. */
export async function loadClubDues(
  organizationId: string,
  capabilities: Capabilities,
  clubYearParam: string | string[] | undefined,
  now = new Date(),
): Promise<ClubDuesPageView | null> {
  if (!(await clubLedgerAvailable(organizationId, capabilities))) return null;
  const clubYear = parseClubYear(clubYearParam) ?? clubYearFor(now);
  const view = await readDues(organizationId, clubYear);
  return { ...view, today: conferenceToday(now), clubYearChoices: clubYearOptions(clubYear, now) };
}

/** Sets the club's dues for a club year: one amount, and an amount for any member type that differs. A member's own amount still wins. */
export async function setClubDues(organizationId: string, input: ClubDuesSettingInput, capabilities: Capabilities, actor: ClubLedgerActor) {
  return getPrisma().$transaction(async (tx) => {
    await guardWrite(tx, organizationId, capabilities);
    const who = actorFields(actor);
    const typeAmounts = input.typeAmountsCents ?? {};
    const data = {
      defaultAmountCents: input.defaultAmountCents,
      youthAmountCents: typeAmounts.YOUTH ?? null,
      staffAmountCents: typeAmounts.STAFF ?? null,
      adultAmountCents: typeAmounts.ADULT ?? null,
      underageAmountCents: typeAmounts.UNDERAGE ?? null,
      updatedByAccountId: who.accountId,
      updatedByUserId: who.userId,
    };
    const saved = await tx.clubDuesSetting.upsert({
      where: { organizationId_clubYear: { organizationId, clubYear: input.clubYear } },
      create: { organizationId, clubYear: input.clubYear, ...data },
      update: data,
      select: { id: true },
    });
    const audit = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_DUES_SET",
      entityType: "ClubDuesSetting",
      entityId: saved.id,
      summary: "Set the club's dues for a club year.",
      metadata: {
        organizationId,
        settingId: saved.id,
        clubYear: input.clubYear,
        defaultAmountCents: input.defaultAmountCents,
        typeAmountsCents: Object.fromEntries(CLUB_DUES_MEMBER_TYPES.flatMap((type) => (typeAmounts[type] ?? null) === null ? [] : [[type, typeAmounts[type]]])),
        ...audit.metadata,
      },
    }, tx);
    return { id: saved.id };
  });
}

/** Sets one member's own dues amount (zero waives it), or clears it so the club's amount for their type applies. */
export async function setMemberDuesAmount(
  organizationId: string,
  rosterMemberId: string,
  input: ClubDuesMemberAmountInput,
  capabilities: Capabilities,
  actor: ClubLedgerActor,
) {
  return getPrisma().$transaction(async (tx) => {
    await guardWrite(tx, organizationId, capabilities);
    const member = await tx.clubRosterMember.findFirst({ where: { id: rosterMemberId, organizationId, status: "ACTIVE", personId: { not: null } }, select: { id: true } });
    if (!member) throw new ClubLedgerError("MEMBER_NOT_FOUND", "That member could not be found.");
    const who = actorFields(actor);
    if (input.amountCents === null) {
      await tx.clubDuesMemberAmount.deleteMany({ where: { rosterMemberId, organizationId } });
    } else {
      const data = { amountCents: input.amountCents, updatedByAccountId: who.accountId, updatedByUserId: who.userId };
      await tx.clubDuesMemberAmount.upsert({ where: { rosterMemberId }, create: { organizationId, rosterMemberId, ...data }, update: data });
    }
    const audit = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_DUES_MEMBER_AMOUNT_SET",
      entityType: "ClubRosterMember",
      entityId: rosterMemberId,
      summary: input.amountCents === null ? "Cleared a member's own dues amount." : "Set a member's own dues amount.",
      metadata: { organizationId, rosterMemberId, amountCents: input.amountCents, ...audit.metadata },
    }, tx);
    return { id: rosterMemberId };
  });
}

type UniqueViolation = { code?: unknown };
const isUniqueViolation = (error: unknown) => typeof error === "object" && error !== null && (error as UniqueViolation).code === "P2002";

/**
 * Records a dues payment: one money-in line under Dues, linked to the member. A second submit with the same key (a double
 * click, a retry) gives back the first line and writes nothing, so a payment is never counted twice.
 */
export async function recordDuesPayment(
  organizationId: string,
  rosterMemberId: string,
  input: ClubDuesPaymentInput,
  capabilities: Capabilities,
  actor: ClubLedgerActor,
): Promise<{ id: string; duplicate: boolean }> {
  const existingFor = async (db: Pick<ReturnType<typeof getPrisma>, "clubLedgerEntry">) => {
    const found = await db.clubLedgerEntry.findFirst({ where: { organizationId, idempotencyKey: input.idempotencyKey }, select: { id: true, duesRosterMemberId: true, amountCents: true, occurredOn: true } });
    if (!found) return null;
    // The same key for a different member, amount or date is a different payment, not a retry.
    if (found.duesRosterMemberId !== rosterMemberId || found.amountCents !== input.amountCents || found.occurredOn !== input.occurredOn) throw new ClubLedgerError("DUPLICATE_KEY", "That payment was already recorded with different details. Reload the page and try again.");
    return { id: found.id, duplicate: true };
  };
  try {
    return await getPrisma().$transaction(async (tx) => {
      await guardWrite(tx, organizationId, capabilities);
      // A retry of a saved payment gets the first line back, even if the member has since left the active roster.
      const repeat = await existingFor(tx);
      if (repeat) return repeat;
      const member = await tx.clubRosterMember.findFirst({
        where: { id: rosterMemberId, organizationId, status: "ACTIVE", personId: { not: null } },
        select: { id: true, clubYear: true, person: { select: { firstName: true, lastName: true } } },
      });
      if (!member) throw new ClubLedgerError("MEMBER_NOT_FOUND", "That member could not be found.");
      const who = actorFields(actor);
      const created = await tx.clubLedgerEntry.create({
        data: {
          organizationId,
          kind: "INCOME",
          amountCents: input.amountCents,
          occurredOn: input.occurredOn,
          category: CLUB_DUES_CATEGORY,
          description: `Dues for ${member.clubYear}`,
          counterparty: member.person ? formatPersonName(member.person) || null : null,
          duesRosterMemberId: member.id,
          paymentMethod: input.method,
          checkNumber: input.method === "CHECK" ? input.checkNumber ?? null : null,
          idempotencyKey: input.idempotencyKey,
          createdByAccountId: who.accountId,
          createdByUserId: who.userId,
          updatedByAccountId: who.accountId,
          updatedByUserId: who.userId,
        },
        select: { id: true },
      });
      const audit = auditActor(actor);
      await writeAuditLog({
        ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
        action: "CLUB_DUES_PAYMENT_RECORDED",
        entityType: "ClubLedgerEntry",
        entityId: created.id,
        summary: "Recorded a dues payment in the club ledger.",
        metadata: { organizationId, entryId: created.id, rosterMemberId: member.id, kind: "INCOME", amountCents: input.amountCents, ...audit.metadata },
      }, tx);
      return { id: created.id, duplicate: false };
    });
  } catch (error) {
    // Two submits at the same moment: the second hits the unique key. Give back the first line.
    if (isUniqueViolation(error)) {
      const repeat = await existingFor(getPrisma());
      if (repeat) return repeat;
    }
    throw error;
  }
}

export type ClubLedgerReceipt = {
  receiptNumber: string;
  clubName: string;
  entryId: string;
  amountCents: number;
  occurredOn: string;
  category: string;
  description: string;
  /** The member who paid, or the name recorded on the line; null when none was recorded. */
  payerName: string | null;
  method: string | null;
  checkNumber: string | null;
  isVoided: boolean;
  voidReason: string | null;
};

/** A receipt for one money-in line of this club, or null when this viewer or club cannot use the ledger or the line is not this club's money-in line. */
export async function loadClubLedgerReceipt(organizationId: string, capabilities: Capabilities, entryId: string): Promise<ClubLedgerReceipt | null> {
  if (!(await clubLedgerAvailable(organizationId, capabilities))) return null;
  const prisma = getPrisma();
  const [entry, club] = await Promise.all([
    prisma.clubLedgerEntry.findFirst({
      where: { id: entryId, organizationId, kind: "INCOME" },
      select: {
        id: true,
        amountCents: true,
        occurredOn: true,
        category: true,
        description: true,
        counterparty: true,
        paymentMethod: true,
        checkNumber: true,
        voidedAt: true,
        voidReason: true,
        duesMember: { select: { person: { select: { firstName: true, lastName: true } } } },
      },
    }),
    prisma.organization.findUnique({ where: { id: organizationId }, select: { name: true } }),
  ]);
  if (!entry || !club) return null;
  const memberName = entry.duesMember?.person ? formatPersonName(entry.duesMember.person) : "";
  return {
    receiptNumber: receiptNumber(entry.id),
    clubName: club.name,
    entryId: entry.id,
    amountCents: entry.amountCents,
    occurredOn: entry.occurredOn,
    category: entry.category,
    description: entry.description,
    payerName: memberName || entry.counterparty || null,
    method: entry.paymentMethod,
    checkNumber: entry.checkNumber,
    isVoided: entry.voidedAt !== null,
    voidReason: entry.voidReason,
  };
}

export type ClubYearEndView = {
  clubName: string;
  summary: YearEndSummary;
  /** Every year with a line, plus the current year, newest first, for the filter. */
  years: number[];
  dues: ClubDuesView;
  clubYearChoices: string[];
  today: string;
};

/** The year-end summary for the church treasurer, or null when this viewer or club cannot use the ledger. */
export async function loadYearEndSummary(
  organizationId: string,
  capabilities: Capabilities,
  yearParam: string | string[] | undefined,
  clubYearParam: string | string[] | undefined,
  now = new Date(),
): Promise<ClubYearEndView | null> {
  if (!(await clubLedgerAvailable(organizationId, capabilities))) return null;
  const prisma = getPrisma();
  const currentYear = conferenceYear(now);
  const year = parseLedgerYear(yearParam) ?? currentYear;
  const clubYear = parseClubYear(clubYearParam) ?? defaultSummaryClubYear(year, currentYear, clubYearFor(now));
  const [rows, later, club, dues] = await Promise.all([
    prisma.clubLedgerEntry.findMany({ where: { organizationId, occurredOn: { lt: `${year + 1}-01-01` } }, select: LEDGER_ROW_SELECT }),
    prisma.clubLedgerEntry.findMany({ where: { organizationId, occurredOn: { gte: `${year + 1}-01-01` } }, select: { occurredOn: true } }),
    prisma.organization.findUnique({ where: { id: organizationId }, select: { name: true } }),
    readDues(organizationId, clubYear),
  ]);
  const ledgerRows: LedgerRow[] = rows.map((row) => ({ ...row, kind: row.kind as ClubLedgerKind }));
  const years = [...new Set([...ledgerRows.map((row) => Number(row.occurredOn.slice(0, 4))), ...later.map((row) => Number(row.occurredOn.slice(0, 4))), currentYear, year])].sort((a, b) => b - a);
  const choices = new Set([...clubYearOptions(clubYear, now), clubYearStartingIn(year)]);
  return {
    clubName: club?.name ?? "",
    summary: buildYearEndSummary(ledgerRows, year),
    years,
    dues,
    clubYearChoices: [...choices].filter(isClubYear).sort().reverse(),
    today: conferenceToday(now),
  };
}
