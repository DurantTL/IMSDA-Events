import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { AccountEmailNotConfiguredError, getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { escapeHtml } from "@/modules/communications/email-html";
import { emailLayoutContent } from "@/modules/communications/email-layout";
import { loadEmailLayoutSettings } from "@/modules/communications/email-layout-settings";
import { loadBranding } from "@/modules/system-admin/branding";
import type { BlockEmailContext } from "@/modules/content-blocks/email-render";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";
import { draftDocumentSchema } from "@/modules/content-blocks/draft-schemas";
import { TEST_SENDS_PER_HOUR } from "@/modules/content-blocks/draft-test-send";
import {
  SAMPLE_REMINDER_VALUES,
  checkReminderDesign,
  previewReminderDesignContent,
  reminderDesignKey,
  renderReminderDesign,
  starterReminderDesign,
  type ReminderDesignContent,
  type ReminderDesignSlug,
} from "@/modules/club-reports/monthly-reminder-design-domain";

/**
 * Saving, publishing and testing the block designs of the Monthly Record reminder (#2190). Every caller has passed
 * `requireClubsAdministration()`. Publishing changes only the wording the automatic reminder uses: it sends nothing and
 * does not touch the reminder's on/off switch. A test goes to the signed-in person's own address and nowhere else.
 */

type Actor = { id: string; email: string; displayName: string };

/** The `updatedAt` of a design nobody has saved yet, so a first save and a first publish have a version to name. */
export const UNSAVED_DESIGN_VERSION = new Date(0).toISOString();

export type ReminderDesignRecord = ReminderDesignContent & {
  updatedAt: string;
  /** False for a starting design nobody has saved or published. */
  stored: boolean;
  /** When the design in use was published, or null when the built-in wording is in use. */
  publishedAt: string | null;
};

const STALE = "Someone else saved this design after you opened it. Reload the page to see their version.";

export async function getReminderDesign(slug: ReminderDesignSlug): Promise<ReminderDesignRecord> {
  const row = await getPrisma().automaticEmailDesign.findUnique({ where: { key: reminderDesignKey(slug) } });
  if (!row) return { ...starterReminderDesign(slug), updatedAt: UNSAVED_DESIGN_VERSION, stored: false, publishedAt: null };
  const parsed = draftDocumentSchema.safeParse(row.document);
  const content = parsed.success ? { subject: row.subject, preheader: row.preheader, document: parsed.data } : starterReminderDesign(slug);
  return { ...content, updatedAt: row.updatedAt.toISOString(), stored: true, publishedAt: row.publishedAt?.toISOString() ?? null };
}

/** When each reminder's design was published; null means the built-in wording. */
export async function reminderDesignStatuses(): Promise<Record<ReminderDesignSlug, string | null>> {
  const rows = await getPrisma().automaticEmailDesign.findMany({
    where: { key: { in: [reminderDesignKey("early"), reminderDesignKey("overdue")] } },
    select: { key: true, publishedAt: true },
  });
  const at = (slug: ReminderDesignSlug) => rows.find((row) => row.key === reminderDesignKey(slug))?.publishedAt?.toISOString() ?? null;
  return { early: at("early"), overdue: at("overdue") };
}

/**
 * The published design the automatic reminder sends, or null for the built-in wording. A design that cannot be read is
 * reported and left out, so a fault here never stops the reminder itself.
 */
export async function loadPublishedReminderDesign(slug: ReminderDesignSlug): Promise<ReminderDesignContent | null> {
  try {
    const row = await getPrisma().automaticEmailDesign.findUnique({
      where: { key: reminderDesignKey(slug) },
      select: { publishedSubject: true, publishedPreheader: true, publishedDocument: true },
    });
    if (!row?.publishedDocument || !row.publishedSubject) return null;
    const document = draftDocumentSchema.parse(row.publishedDocument);
    const design = { subject: row.publishedSubject, preheader: row.publishedPreheader ?? "", document };
    if (!renderReminderDesign(design, SAMPLE_REMINDER_VALUES)) throw new Error("The published design no longer renders.");
    return design;
  } catch (error) {
    logError("The Monthly Record reminder design could not be read; the built-in wording is used.", error, { reminder: slug });
    return null;
  }
}

/** The footer facts a real reminder carries, so the preview shows the same "why you got this" line and help line. */
async function reminderContext(): Promise<BlockEmailContext> {
  const settings = await loadEmailLayoutSettings(getPrisma(), await loadBranding());
  const layout = emailLayoutContent({ templateKey: "MONTHLY_RECORD_REMINDER", settings });
  return {
    resolveImageUrl: () => null,
    subject: "",
    headerName: layout.headerName,
    organizationName: layout.organizationName,
    whyLine: layout.whyLine,
    helpLine: layout.helpLine,
  };
}

export async function previewReminderDesign(content: ReminderDesignContent) {
  return previewReminderDesignContent(content, await reminderContext());
}

export async function saveReminderDesign(actor: Actor, slug: ReminderDesignSlug, content: ReminderDesignContent, baseUpdatedAt: string) {
  const prisma = getPrisma();
  const key = reminderDesignKey(slug);
  const data = {
    subject: content.subject, preheader: content.preheader,
    document: content.document as unknown as Prisma.InputJsonValue, updatedByUserId: actor.id,
  };
  let result = await prisma.automaticEmailDesign.updateMany({ where: { key, updatedAt: new Date(baseUpdatedAt) }, data });
  if (result.count === 0 && baseUpdatedAt === UNSAVED_DESIGN_VERSION) {
    result = await prisma.automaticEmailDesign.createMany({ data: [{ key, ...data }], skipDuplicates: true });
  }
  if (result.count === 0) throw new MessageDraftError("STALE", STALE);
  await writeAuditLog({
    actorUserId: actor.id, action: "AUTOMATIC_EMAIL_DESIGN_SAVED", entityType: "AutomaticEmailDesign", entityId: key,
    summary: "Saved a Monthly Record reminder design.", metadata: { blocks: content.document.blocks.length },
  });
  return getReminderDesign(slug);
}

/** Puts the saved design into use. It must pass the Send Check, including the link to the record. */
export async function publishReminderDesign(actor: Actor, slug: ReminderDesignSlug, baseUpdatedAt: string, now = new Date()) {
  const design = await getReminderDesign(slug);
  if (design.updatedAt !== baseUpdatedAt) throw new MessageDraftError("STALE", STALE);
  const errors = checkReminderDesign(design, await reminderContext()).filter((issue) => issue.level === "error");
  // The Send Check reports an error whenever the email cannot be made.
  if (errors.length > 0) throw new MessageDraftError("NOT_READY", `Fix the Send Check errors first. ${errors[0]!.message}`);
  const prisma = getPrisma();
  const key = reminderDesignKey(slug);
  const document = design.document as unknown as Prisma.InputJsonValue;
  const published = {
    publishedSubject: design.subject, publishedPreheader: design.preheader, publishedDocument: document,
    publishedAt: now, publishedByUserId: actor.id,
  };
  await prisma.$transaction(async (tx) => {
    // `updatedAt` stays the version on the person's screen: publishing does not change the working copy.
    const updatedAt = new Date(baseUpdatedAt);
    let result = await tx.automaticEmailDesign.updateMany({ where: { key, updatedAt }, data: { ...published, updatedAt } });
    if (result.count === 0 && baseUpdatedAt === UNSAVED_DESIGN_VERSION) {
      // The starting design was published without being saved first: it becomes the working copy too.
      result = await tx.automaticEmailDesign.createMany({
        data: [{ key, subject: design.subject, preheader: design.preheader, document, updatedByUserId: actor.id, updatedAt, ...published }],
        skipDuplicates: true,
      });
    }
    if (result.count === 0) throw new MessageDraftError("STALE", STALE);
    await writeAuditLog({
      actorUserId: actor.id, action: "AUTOMATIC_EMAIL_DESIGN_PUBLISHED", entityType: "AutomaticEmailDesign", entityId: key,
      summary: "Published a Monthly Record reminder design. The automatic reminder now uses it.", metadata: { blocks: design.document.blocks.length },
    }, tx);
  });
  return getReminderDesign(slug);
}

/** Goes back to the built-in wording. The saved design stays, to be published again if wanted. */
export async function restoreBuiltInReminderWording(actor: Actor, slug: ReminderDesignSlug) {
  const prisma = getPrisma();
  const key = reminderDesignKey(slug);
  // `updatedAt` is written back as it was, so someone editing the design can still save it. The write applies only to the
  // version just read: if a save lands in between, it reads again rather than putting the older version number back.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = await prisma.automaticEmailDesign.findUnique({ where: { key }, select: { updatedAt: true, publishedAt: true } });
    if (!row?.publishedAt) return getReminderDesign(slug);
    const done = await prisma.$transaction(async (tx) => {
      const result = await tx.automaticEmailDesign.updateMany({
        where: { key, updatedAt: row.updatedAt },
        data: {
          publishedSubject: null, publishedPreheader: null, publishedDocument: Prisma.DbNull,
          publishedAt: null, publishedByUserId: null, updatedAt: row.updatedAt,
        },
      });
      if (result.count === 0) return false;
      await writeAuditLog({
        actorUserId: actor.id, action: "AUTOMATIC_EMAIL_DESIGN_REMOVED", entityType: "AutomaticEmailDesign", entityId: key,
        summary: "Went back to the built-in wording for a Monthly Record reminder.", metadata: {},
      }, tx);
      return true;
    });
    if (done) return getReminderDesign(slug);
  }
  throw new MessageDraftError("STALE", "Someone is saving this design right now. Try again in a moment.");
}

const TEST_NOTE = "This is a test of a Monthly Record reminder design, sent to you only. The club, name and link in it are made up.";

/** Sends the saved design, filled with made-up values, to the signed-in person's own address. */
export async function sendReminderDesignTest(actor: Actor, slug: ReminderDesignSlug) {
  const design = await getReminderDesign(slug);
  if (!isAccountEmailConfigured()) {
    throw new MessageDraftError("EMAIL_NOT_CONFIGURED", "Email sending is not set up on this site yet, so a test cannot be sent. Ask a system administrator to set it up.");
  }
  const errors = checkReminderDesign(design, await reminderContext()).filter((issue) => issue.level === "error");
  const rendered = renderReminderDesign(design, SAMPLE_REMINDER_VALUES);
  if (errors.length > 0 || !rendered) {
    throw new MessageDraftError("NOT_READY", `Fix the Send Check errors first. ${errors[0]?.message ?? ""}`.trim());
  }
  const prisma = getPrisma();
  // The builder's own hourly test limit, counted together with draft tests.
  const recent = await prisma.messageOutbox.count({
    where: {
      templateKey: "BLOCK_EMAIL_TEST",
      metadata: { path: ["testedByUserId"], equals: actor.id },
      createdAt: { gte: new Date(Date.now() - 60 * 60 * 1000) },
    },
  });
  if (recent >= TEST_SENDS_PER_HOUR) {
    throw new MessageDraftError("TEST_LIMIT", `You have sent ${TEST_SENDS_PER_HOUR} tests in the last hour. Try again later.`);
  }
  const sender = getAccountEmailSender(await loadBranding());
  const note = `<p class="em-muted" style="margin:0 0 16px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;">${escapeHtml(TEST_NOTE)}</p>`;
  const message = await prisma.messageOutbox.create({
    data: {
      eventId: null,
      templateKey: "BLOCK_EMAIL_TEST",
      recipientKind: "TEST",
      recipientEmail: actor.email.trim().toLowerCase(),
      recipientName: actor.displayName,
      senderNameSnapshot: sender.name,
      senderEmailSnapshot: sender.address,
      replyToEmailSnapshot: sender.replyTo,
      subjectSnapshot: `[Test] ${rendered.subject}`.slice(0, 220),
      bodyTextSnapshot: `${TEST_NOTE}\n\n${rendered.bodyText}`,
      bodyHtmlSnapshot: `${note}${rendered.bodyHtml}`,
      preheaderSnapshot: rendered.preheader,
      metadata: { trigger: "BLOCK_EMAIL_TEST", realDelivery: true, testedByUserId: actor.id, automaticEmail: reminderDesignKey(slug) },
      idempotencyKey: `block-test:${randomUUID()}`,
      correlationId: randomUUID(),
      status: "PENDING",
    },
    select: { id: true },
  });
  await writeAuditLog({
    actorUserId: actor.id, action: "AUTOMATIC_EMAIL_DESIGN_TEST_SENT", entityType: "AutomaticEmailDesign", entityId: reminderDesignKey(slug),
    summary: "Sent a test of a Monthly Record reminder design to the sender's own address.", metadata: { messageId: message.id },
  });
  try {
    await processAccountEmailQueue({ messageIds: [message.id], limit: 1 });
  } catch (error) {
    // Queued is what matters; the outbox sweep tries again.
    if (!(error instanceof AccountEmailNotConfiguredError)) logError("A reminder design test could not be delivered now.", error);
  }
  return { messageId: message.id };
}
