import "server-only";

import { Prisma } from "@prisma/client";
import { releaseStaleMerchandisePayments } from "@/modules/merchandise/card-payment-release";
import { getMerchandiseCatalogForProjection } from "@/modules/merchandise/catalog-repository";
import {
  buildPublicMerchandiseOffer,
  planRegistrationMerchandiseOrder,
  summarizeMerchandiseDraft,
} from "@/modules/merchandise/registration-order-domain";
import { getSquareConfiguration } from "@/modules/payments/square-config";
import type { PublicMerchandiseOffer, RegistrationMerchandiseSummary, RequestedMerchandiseLine } from "@/modules/merchandise/registration-order-schema";

const countedStatuses = ["PENDING", "PAID", "COMPED"] as const;

/** An order holds stock while it has no registration link (a staff order) or its registration is not cancelled. */
const activeRegistrationOrder = [{ registrationId: null }, { registration: { status: { not: "CANCELLED" as const } } }];

/** Units on PENDING, PAID or COMPED orders, by variant id. */
export async function soldByVariant(client: Prisma.TransactionClient, variantIds: string[]) {
  const sold = new Map<string, number>();
  if (variantIds.length === 0) return sold;
  const rows = await client.merchandiseOrderLine.groupBy({
    by: ["variantId"],
    where: { variantId: { in: variantIds }, order: { status: { in: [...countedStatuses] }, OR: activeRegistrationOrder } },
    _sum: { quantity: true },
  });
  for (const row of rows) if (row.variantId) sold.set(row.variantId, row._sum.quantity ?? 0);
  return sold;
}

/** Where an item's picture is served from, or nothing while the event is unpublished (the route would refuse it). */
export async function merchandiseArtworkUrl(client: Prisma.TransactionClient, eventId: string) {
  const event = await client.event.findUnique({ where: { id: eventId }, select: { slug: true, isPublished: true, archivedAt: true } });
  if (!event?.isPublished || event.archivedAt) return undefined;
  return (assetId: string) => `/api/public/events/${encodeURIComponent(event.slug)}/assets/${encodeURIComponent(assetId)}?w=320`;
}

/** The merchandise a registrant can add: null when the catalog is off, not approved, or has nothing buyable. */
export async function getPublicMerchandiseOffer(eventId: string, client: Prisma.TransactionClient): Promise<PublicMerchandiseOffer | null> {
  const catalog = await getMerchandiseCatalogForProjection(eventId, {}, client);
  const variantIds = catalog.products.flatMap((product) => product.variants.map((variant) => variant.id));
  if (!catalog.isEnabled || catalog.status !== "APPROVED" || variantIds.length === 0) return null;
  const offer = buildPublicMerchandiseOffer(catalog, await soldByVariant(client, variantIds), undefined, await merchandiseArtworkUrl(client, eventId));
  if (!offer) return null;
  const settings = await client.merchandiseCatalog.findUnique({ where: { eventId }, select: { onlinePaymentEnabled: true } });
  return settings?.onlinePaymentEnabled && getSquareConfiguration().paymentConfigured ? { ...offer, onlinePayment: true } : offer;
}

/**
 * Records a pending merchandise order for a new registration, inside that registration's transaction. It is not charged
 * with the registration: no card fee, no tax, and it is not part of the registration total. Selected variant rows are
 * locked first so two registrations racing for the last item cannot both take it.
 */
export async function recordRegistrationMerchandiseOrder(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    registrationId: string;
    confirmationCode: string;
    purchaser: { name: string; email: string };
    lines: RequestedMerchandiseLine[];
    now?: Date;
  },
): Promise<RegistrationMerchandiseSummary> {
  const variantIds = [...new Set(input.lines.map((line) => line.variantId))];
  // Locked in a fixed order so concurrent orders for overlapping sizes cannot deadlock.
  // Only this event's variants are locked; an id from another event is left alone and then refused as unavailable.
  await tx.$queryRaw(Prisma.sql`SELECT v."id" FROM "MerchandiseProductVariant" v JOIN "MerchandiseProduct" p ON p."id" = v."productId" WHERE v."id" IN (${Prisma.join([...variantIds].sort())}) AND p."eventId" = ${input.eventId} ORDER BY v."id" FOR UPDATE OF v`);
  // Holds from card requests Square never confirmed are given up first, so they do not read as sold out.
  await releaseStaleMerchandisePayments(tx, input.eventId, input.now ?? new Date());
  const catalog = await getMerchandiseCatalogForProjection(input.eventId, {}, tx);
  const sold = await soldByVariant(tx, variantIds);
  const draft = planRegistrationMerchandiseOrder(catalog, sold, {
    eventId: input.eventId,
    registrationId: input.registrationId,
    purchaserSnapshot: { name: input.purchaser.name, email: input.purchaser.email, confirmationCode: input.confirmationCode },
    lines: input.lines,
  }, (input.now ?? new Date()).toISOString());
  await tx.merchandiseOrder.create({
    data: {
      eventId: draft.eventId,
      registrationId: draft.registrationId,
      purchaserSnapshot: draft.purchaserSnapshot as Prisma.InputJsonValue,
      clientRequestId: draft.clientRequestId,
      requestFingerprint: draft.requestFingerprint,
      status: "PENDING",
      subtotalCents: draft.subtotalCents,
      feeCents: draft.feeCents,
      taxCents: draft.taxCents,
      totalCents: draft.totalCents,
      paymentMethod: null,
      lines: {
        create: draft.lines.map((line) => ({
          eventId: line.eventId,
          productId: line.productId,
          productNameSnapshot: line.productNameSnapshot,
          variantId: line.variantId,
          variantLabelSnapshot: line.variantLabelSnapshot,
          availabilityId: line.availabilityId,
          unitPriceCentsSnapshot: line.unitPriceCentsSnapshot,
          quantity: line.quantity,
          taxTreatmentSnapshot: line.taxTreatmentSnapshot,
          feePolicySnapshot: line.feePolicySnapshot,
          lineTotalCents: line.lineTotalCents,
        })),
      },
    },
  });
  return summarizeMerchandiseDraft(draft);
}

/** The merchandise summary for a registration already submitted, read for a replayed confirmation. Null when it has no order. */
export async function getRegistrationMerchandiseSummary(
  client: Prisma.TransactionClient,
  registrationId: string,
): Promise<RegistrationMerchandiseSummary | null> {
  const order = await client.merchandiseOrder.findFirst({
    where: { registrationId, clientRequestId: `registration:${registrationId}` },
    select: { totalCents: true, lines: { orderBy: { createdAt: "asc" }, select: { productNameSnapshot: true, variantLabelSnapshot: true, quantity: true, lineTotalCents: true } } },
  });
  if (!order) return null;
  return {
    lines: order.lines.map((line) => ({ productName: line.productNameSnapshot, variantLabel: line.variantLabelSnapshot, quantity: line.quantity, lineTotalCents: line.lineTotalCents })),
    totalCents: order.totalCents,
  };
}
