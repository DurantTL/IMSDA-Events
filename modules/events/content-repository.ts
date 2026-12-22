import "server-only";

import { Prisma } from "@prisma/client";

import { getPrisma } from "@/lib/prisma";
import { customHtmlAssetIds, sanitizeCustomHtml } from "@/modules/events/content-html";
import { keepHeaderImageInLibrary } from "@/modules/events/image-library";
import {
  blockAssetIds,
  hasBlockData,
  parseBlockData,
  checkContactBlockData,
  parseEventContentItems,
  registrationFormKinds,
  type ContactData,
  type EventContentInput,
  type EventContentItem,
  type EventContentKind,
  type EventContentPlacement,
  type EventContentTone,
  effectiveScheduledPublishAt,
} from "@/modules/events/content-schemas";
import { SCHEDULE_NOT_FUTURE_MESSAGE } from "@/modules/events/content-schedule";
import { recordPageVersionIfChanged, type PageVersionSource } from "@/modules/events/page-versions";

/** Thrown when a content save cannot be honored as written. */
export class EventContentError extends Error {
  constructor(
    public readonly code: "ASSET_NOT_IN_EVENT" | "ASSET_NOT_AN_IMAGE" | "CUSTOM_HTML_FORBIDDEN" | "INVALID_CONTACT" | "SCHEDULE_NOT_FUTURE" | "PAGE_NOT_FOUND",
    message: string,
  ) {
    super(message);
    this.name = "EventContentError";
  }
}

export type EventContentLinkRecord = {
  label: string;
  description: string;
  /** Set when the tile points elsewhere. Exactly one of these two is non-null. */
  url: string | null;
  /** Set when the tile points at a file uploaded here. */
  assetId: string | null;
};

export type EventContentSectionRecord = {
  id: string;
  kind: EventContentKind;
  title: string;
  body: string;
  /** NOTICE cards only; null for every other kind. */
  tone: EventContentTone | null;
  placement: EventContentPlacement;
  /** STEPS and CHECKLIST entries; empty for every other kind. */
  items: EventContentItem[];
  /** Per-kind block content (#816), as stored; `{}` for the older kinds. Parse with `parseBlockData`. */
  data: Record<string, unknown>;
  isPublished: boolean;
  /** When an unpublished section publishes itself (#1514), as an ISO time; null for none. */
  scheduledPublishAt: string | null;
  links: EventContentLinkRecord[];
};

const sectionSelect = {
  id: true,
  kind: true,
  title: true,
  body: true,
  tone: true,
  placement: true,
  items: true,
  data: true,
  isPublished: true,
  scheduledPublishAt: true,
  links: {
    orderBy: { position: "asc" as const },
    select: { label: true, description: true, url: true, assetId: true },
  },
} as const;

type StoredSection = Omit<EventContentSectionRecord, "items" | "data" | "scheduledPublishAt"> & {
  items: unknown;
  data: unknown;
  scheduledPublishAt: Date | null;
};

function toRecord(section: StoredSection): EventContentSectionRecord {
  const data = section.data && typeof section.data === "object" && !Array.isArray(section.data)
    ? (section.data as Record<string, unknown>)
    : {};
  return {
    ...section,
    scheduledPublishAt: section.scheduledPublishAt ? section.scheduledPublishAt.toISOString() : null,
    items: parseEventContentItems(section.items),
    data,
  };
}

/** Every section of the event page (or of one extra page, #2312), published or not. For staff. */
export async function listEventContentSections(
  eventId: string,
  pageId: string | null = null,
): Promise<EventContentSectionRecord[]> {
  const rows = await getPrisma().eventContentSection.findMany({
    where: { eventId, pageId },
    orderBy: { position: "asc" },
    select: sectionSelect,
  });
  return rows.map(toRecord);
}

/**
 * Only what a visitor may see.
 *
 * Filtered in the query rather than after loading. An unpublished section is a
 * draft about an event that has not happened — pulling it into the process and
 * trusting the renderer to drop it is one careless map away from publishing it.
 */
export async function listPublishedEventContentSections(
  eventId: string,
  pageId: string | null = null,
): Promise<EventContentSectionRecord[]> {
  const rows = await getPrisma().eventContentSection.findMany({
    where: { eventId, pageId, isPublished: true },
    orderBy: { position: "asc" },
    select: sectionSelect,
  });
  return rows.map(toRecord);
}

/**
 * Published info cards placed at the top of the registration form, looked up
 * by the event's public slug. Same rule as the public page: drafts are
 * filtered in the query.
 */
export async function listPublishedRegistrationInfoCards(
  eventSlug: string,
): Promise<EventContentSectionRecord[]> {
  const rows = await getPrisma().eventContentSection.findMany({
    where: {
      event: { slug: eventSlug, isPublished: true, archivedAt: null },
      pageId: null,
      isPublished: true,
      kind: { in: [...registrationFormKinds] },
      placement: { in: ["REGISTRATION_FORM", "BOTH"] },
    },
    orderBy: { position: "asc" },
    select: sectionSelect,
  });
  return rows.map(toRecord);
}

/**
 * Replaces the event page, or one extra page (`options.pageId`, #2312), in one transaction.
 *
 * Whole-page rather than per-section: staff reorder and edit together, and a
 * partial save would leave the page in a state nobody chose. Sections are
 * rewritten rather than diffed — they carry no history worth preserving, and
 * matching them up by content would guess wrong the first time two sections
 * shared a heading.
 */
export async function replaceEventContent(
  eventId: string,
  input: EventContentInput,
  actorUserId: string,
  options: {
    isSystemAdmin?: boolean;
    /** An extra page's id; omit for the event page. Only that page's blocks are read and replaced. */
    pageId?: string | null;
    source?: PageVersionSource;
    restoredFromId?: string | null;
    /** An audit row written in the same transaction as the save (a rollback's own entry, #1514). */
    extraAudit?: { action: string; entityType: string; entityId: string; summary: string; metadata: Prisma.InputJsonValue };
  } = {},
) {
  const prisma = getPrisma();
  const isSystemAdmin = options.isSystemAdmin === true;
  const pageId = options.pageId ?? null;
  // An extra page has no place on the registration form.
  const sectionInputs = pageId ? input.sections.map((section) => ({ ...section, placement: "PUBLIC_PAGE" as const })) : input.sections;

  // Everything that reaches the database is prepared here, once. Custom HTML
  // is sanitized here (and again whenever it renders); block data is re-parsed
  // so only the schema's own fields are stored, never extra keys a client sent.
  // The header banner is always first, whatever order the client sent.
  const orderedSections = [...sectionInputs].sort(
    (a, b) => Number(b.kind === "HERO") - Number(a.kind === "HERO"),
  );
  const prepared = orderedSections.map((section) => {
    // Trimmed after sanitizing: the sanitizer can leave edge whitespace (for
    // example after a removed comment), and the schema trims what comes back.
    const body = section.kind === "CUSTOM_HTML" ? sanitizeCustomHtml(section.body).trim() : section.body;
    const data = hasBlockData(section.kind) ? parseBlockData(section.kind, section.data) : null;
    const blockAssets = section.kind === "CUSTOM_HTML"
      ? customHtmlAssetIds(body)
      : blockAssetIds(section.kind, data);
    // Set below, inside the transaction, for a schedule that has already come due (#1514).
    return { section, body, data, blockAssets, publishNow: false, publishedBySweep: false };
  });
  const saveTime = new Date();

  const linkedAssetIds = [...new Set(
    input.sections.flatMap((section) => (
      section.kind === "RESOURCE_LINKS" || section.kind === "NOTICE"
        ? section.links.flatMap((link) => (link.assetId ? [link.assetId] : []))
        : []
    )),
  )];
  const imageAssetIds = [...new Set(prepared.flatMap((entry) => entry.blockAssets))];
  const assetsToCheck = [...new Set([...linkedAssetIds, ...imageAssetIds])];
  try {
    await prisma.$transaction(async (tx) => {
      // The page is read inside the save, so a page removed meanwhile (or another event's) is refused.
      const page = pageId
        ? await tx.eventWebsitePage.findFirst({ where: { id: pageId, eventId }, select: { title: true } })
        : null;
      if (pageId && !page) throw new EventContentError("PAGE_NOT_FOUND", "That page is no longer on the event website.");
      // A publish time must be in the future when it is newly entered. The editor sends back the time already stored, and
      // between that time and the next sweep it is in the past: that section is due, so this save publishes it (#1514).
      // An editor left open while the sweep published the section sends it back as a draft with its old time; the sweep
      // keeps that time on the row it published, so only that exact row (same kind, title and time) keeps it published.
      // Matched before the custom HTML check, which then compares such a block as the published block it now is.
      const pastSchedules = prepared.filter((entry) => {
        const at = effectiveScheduledPublishAt(entry.section);
        return at !== null && at.getTime() <= saveTime.getTime();
      });
      if (pastSchedules.length > 0) {
        const candidates = await tx.eventContentSection.findMany({
          where: { eventId, pageId, scheduledPublishAt: { not: null } },
          select: { kind: true, title: true, isPublished: true, scheduledPublishAt: true },
        });
        for (const entry of pastSchedules) {
          const at = effectiveScheduledPublishAt(entry.section)!.getTime();
          const match = candidates.findIndex((row) => (
            row.kind === entry.section.kind && row.title === entry.section.title && row.scheduledPublishAt?.getTime() === at
          ));
          if (match < 0) throw new EventContentError("SCHEDULE_NOT_FUTURE", SCHEDULE_NOT_FUTURE_MESSAGE);
          entry.publishNow = true;
          entry.publishedBySweep = candidates[match]!.isPublished;
          // One stored row answers for one submitted section.
          candidates.splice(match, 1);
        }
      }

      // Custom HTML is system-administrator content. An event administrator's
      // save may carry the existing HTML blocks back unchanged (the editor
      // shows them read-only, publish state included) but may not add one,
      // edit one, publish or unpublish one, or drop one. Reordering is allowed.
      // Compared on the sanitized form, inside the transaction, against what
      // is stored now.
      if (!isSystemAdmin) {
        const stored = await tx.eventContentSection.findMany({
          where: { eventId, pageId, kind: "CUSTOM_HTML" },
          select: { title: true, body: true, isPublished: true, scheduledPublishAt: true },
        });
        // The schedule counts as part of the block (#1514): setting, moving or clearing it is a change.
        const fingerprint = (title: string, body: string, isPublished: boolean, scheduledAt: Date | null) => (
          `${title}\u0000${isPublished}\u0000${scheduledAt ? scheduledAt.toISOString() : ""}\u0000${sanitizeCustomHtml(body).trim()}`
        );
        const expected = stored.map((row) => fingerprint(row.title, row.body, row.isPublished, row.isPublished ? null : row.scheduledPublishAt)).sort();
        const submitted = prepared
          .filter((entry) => entry.section.kind === "CUSTOM_HTML")
          .map((entry) => (entry.publishedBySweep
            ? fingerprint(entry.section.title, entry.body, true, null)
            : fingerprint(entry.section.title, entry.body, entry.section.isPublished, effectiveScheduledPublishAt(entry.section))))
          .sort();
        if (expected.length !== submitted.length || expected.some((value, index) => value !== submitted[index])) {
          throw new EventContentError(
            "CUSTOM_HTML_FORBIDDEN",
            "Only a system administrator can add, change, or remove custom HTML blocks.",
          );
        }
      }

      // A contact's phone must pass the shared check unless the event already stores that same phone for that contact
      // (#1193), so saving the page never fails on an old contact nobody touched. Judged against the stored rows, here, inside
      // the transaction; the browser's own check only guides. Valid phones are stored in one form. No message carries a value.
      if (prepared.some((entry) => entry.section.kind === "CONTACT")) {
        const storedContacts = await tx.eventContentSection.findMany({ where: { eventId, pageId, kind: "CONTACT" }, orderBy: { position: "asc" }, select: { data: true } });
        let ordinal = 0;
        for (const entry of prepared) {
          if (entry.section.kind !== "CONTACT" || !entry.data) continue;
          const checked = checkContactBlockData(entry.data as ContactData, storedContacts.map((row) => row.data), ordinal);
          ordinal += 1;
          if (!checked.ok) throw new EventContentError("INVALID_CONTACT", checked.message);
          entry.data = checked.data;
        }
      }

      // Every linked file must belong to this event. Checked inside the same
      // transaction as the write, against the live table rather than a value
      // read earlier, so a file moved or removed between page load and save
      // cannot slip through. Nothing is written until this passes.
      if (linkedAssetIds.length > 0) {
        const owned = await tx.eventAsset.findMany({
          where: { id: { in: linkedAssetIds }, eventId },
          select: { id: true },
        });
        if (owned.length !== linkedAssetIds.length) {
          throw new EventContentError(
            "ASSET_NOT_IN_EVENT",
            "One of the linked files does not belong to this event. Reload and try again.",
          );
        }
      }
      // A block's picture must be an image uploaded to this event.
      if (imageAssetIds.length > 0) {
        const images = await tx.eventAsset.findMany({
          where: { id: { in: imageAssetIds }, eventId },
          select: { id: true, contentType: true },
        });
        if (images.length !== imageAssetIds.length) {
          throw new EventContentError(
            "ASSET_NOT_IN_EVENT",
            "One of the images does not belong to this event. Reload and try again.",
          );
        }
        if (images.some((image) => !image.contentType.startsWith("image/"))) {
          throw new EventContentError(
            "ASSET_NOT_AN_IMAGE",
            "A block can only show an uploaded PNG, JPEG, or WebP image, not a PDF.",
          );
        }
      }

      // Links and image references go with their section: the foreign keys cascade on delete.
      await tx.eventContentSection.deleteMany({ where: { eventId, pageId } });
      for (const [position, entry] of prepared.entries()) {
        const { section, body, data, blockAssets, publishNow } = entry;
        await tx.eventContentSection.create({
          data: {
            eventId,
            pageId,
            kind: section.kind,
            title: section.title,
            body: ["RICH_TEXT", "NOTICE", "FORMATTED_TEXT", "IMAGE", "CUSTOM_HTML"].includes(section.kind) ? body : "",
            tone: section.kind === "NOTICE" ? section.tone ?? "INFO" : null,
            placement: section.placement,
            items: section.kind === "STEPS" || section.kind === "CHECKLIST"
              ? section.items.map((item) => ({
                title: item.title,
                text: section.kind === "STEPS" ? item.text : "",
              }))
              : [],
            data: data ?? {},
            isPublished: section.isPublished || publishNow,
            scheduledPublishAt: publishNow ? null : effectiveScheduledPublishAt(section),
            position,
            links: section.kind === "RESOURCE_LINKS" || section.kind === "NOTICE"
              ? {
                create: section.links.map((link, linkPosition) => ({
                  label: link.label,
                  description: link.description,
                  // The database carries an XOR check, so exactly one is stored.
                  url: link.assetId ? null : link.url ?? null,
                  assetId: link.assetId ?? null,
                  position: linkPosition,
                })),
              }
              : undefined,
            assets: blockAssets.length > 0
              ? { create: blockAssets.map((assetId) => ({ assetId })) }
              : undefined,
          },
        });
      }
      // Published versions are the event page's history only.
      if (!pageId) {
        await recordPageVersionIfChanged(tx, eventId, {
          source: options.source ?? "SAVE",
          actorUserId,
          restoredFromId: options.restoredFromId ?? null,
        });
      }
      const publishedCount = prepared.filter((entry) => entry.section.isPublished || entry.publishNow).length;
      const customHtmlCount = input.sections.filter((section) => section.kind === "CUSTOM_HTML").length;
      await tx.auditLog.create({
        data: {
          eventId,
          actorUserId,
          action: pageId ? "EVENT_WEBSITE_PAGE_CONTENT_SAVED" : "EVENT_CONTENT_REPLACED",
          entityType: pageId ? "EventWebsitePage" : "EventContentSection",
          entityId: pageId ?? eventId,
          correlationId: `event-content:${eventId}:${Date.now()}`,
          summary: `Saved ${input.sections.length} content section${input.sections.length === 1 ? "" : "s"}${page ? ` on the page "${page.title}"` : ""}, ${publishedCount} published.`,
          metadata: {
            sectionCount: input.sections.length,
            publishedCount,
            customHtmlCount,
            titles: input.sections.map((section) => section.title),
          },
        },
      });
      if (options.extraAudit) {
        await tx.auditLog.create({
          data: {
            eventId,
            actorUserId,
            action: options.extraAudit.action,
            entityType: options.extraAudit.entityType,
            entityId: options.extraAudit.entityId,
            correlationId: `${options.extraAudit.action.toLowerCase()}:${eventId}:${Date.now()}`,
            summary: options.extraAudit.summary,
            metadata: options.extraAudit.metadata,
          },
        });
      }
    });
  } catch (error) {
    // A linked file deleted between the ownership check and the link insert
    // trips the link's foreign key. Nothing was written; say so the same way.
    // Only when a linked file really is gone: a foreign-key failure on the
    // event or the audit actor is a different fault and keeps its 500.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError
      && error.code === "P2003"
      && assetsToCheck.length > 0
      && await prisma.eventAsset.count({ where: { id: { in: assetsToCheck }, eventId } }) < assetsToCheck.length
    ) {
      throw new EventContentError(
        "ASSET_NOT_IN_EVENT",
        "One of the linked files does not belong to this event. Reload and try again.",
      );
    }
    throw error;
  }
  // Every published header image is kept in the shared library (#1913). After the save has committed; never fails it.
  for (const entry of prepared) {
    if (pageId || entry.section.kind !== "HERO" || !(entry.section.isPublished || entry.publishNow)) continue;
    const hero = entry.data as { assetId?: string; alt?: string } | null;
    if (hero?.assetId) await keepHeaderImageInLibrary(eventId, hero.assetId, hero.alt ?? "");
  }
  return listEventContentSections(eventId, pageId);
}
