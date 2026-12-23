import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { EventClosedError, assertEventOpenForMoney } from "@/modules/events/money-lock";
import { cancelUnpaidPurchase, releaseStaleMerchandisePayments } from "@/modules/merchandise/card-payment-release";
import { getMerchandiseCatalogForProjection } from "@/modules/merchandise/catalog-repository";
import {
  isPurchaseOrder,
  merchandiseCardFeeCents,
  merchandiseNotConfirmedMessage,
  merchandiseProviderIdempotencyKey,
  merchandiseRequestFingerprint,
  merchandiseReviewWords,
  purchaseOrderRequestPrefix,
  staleMerchandisePaymentMs,
  type MerchandisePayInput,
  type MerchandiseReviewReason,
} from "@/modules/merchandise/card-payment-domain";
import { merchandiseOrderStatusWords } from "@/modules/merchandise/domain";
import { nextReceiptNumber } from "@/modules/merchandise/order-actions";
import {
  buildPublicMerchandiseOffer,
  planRegistrationMerchandiseOrder,
} from "@/modules/merchandise/registration-order-domain";
import type { PublicMerchandiseOffer, RequestedMerchandiseLine } from "@/modules/merchandise/registration-order-schema";
import { merchandiseArtworkUrl, soldByVariant } from "@/modules/merchandise/registration-orders";
import { dispatchAlerts, type Alert } from "@/modules/operations/alerting";
import { createSquarePayment, type SquarePaymentResult } from "@/modules/payments/square-adapter";
import { getSquareConfiguration, publicSquareConfiguration, type SquareRuntimeConfiguration } from "@/modules/payments/square-config";
import { internalPaymentState } from "@/modules/payments/square-domain";
import { listSquarePayments, SquareAdapterError, type SquareListedPayment } from "@/modules/payments/square-http";
import { runSerializableTransaction } from "@/modules/payments/serializable";
import { authorizeRegistrationAccessToken } from "@/modules/public-access/repository";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * Paying a merchandise order by Square card (#147), and buying merchandise after registration.
 *
 * Merchandise money is its own ledger: a `MerchandiseCardPayment` never creates a registration `Payment` and never
 * changes a registration's total or balance. Off unless the catalog is approved, open and a system administrator
 * turned card payment on.
 *
 * Stock: a purchase made after registration creates its order only together with its payment attempt, so nothing is
 * held by an abandoned cart. A declined or cancelled payment cancels that order and releases the stock. A request
 * Square never confirmed keeps its hold until the webhook answers or `staleMerchandisePaymentMs` passes; a success
 * that arrives after that takes the stock back if it is still there, and otherwise is flagged for staff. An order made
 * with the registration is never cancelled by a failed card: its buyer may still pay another way.
 */

export type MerchandiseCardAuthorization =
  | { kind: "private-link"; token: string }
  | { kind: "attendee-account"; registrationId: string; eventId: string };

export type MerchandiseCardErrorCode =
  | "REGISTRATION_ACCESS_UNAVAILABLE"
  | "MERCHANDISE_UNAVAILABLE"
  | "ORDER_NOT_FOUND"
  | "ORDER_ALREADY_PAID"
  | "PRICE_CHANGED"
  | "PAYMENT_IN_PROGRESS"
  | "PAYMENT_IDEMPOTENCY_CONFLICT"
  | "PAYMENT_ATTEMPT_FAILED"
  | "PAYMENT_NOT_CONFIRMED"
  | "PAYMENT_DECLINED"
  | "PAYMENT_RESULT_UNCERTAIN"
  | "PAYMENT_OPERATION_CONFLICT"
  | "EVENT_CLOSED";

export class MerchandiseCardError extends Error {
  constructor(public readonly code: MerchandiseCardErrorCode, message: string, public readonly status: 404 | 409 | 422 | 503, public readonly retryable = false) {
    super(message);
    this.name = "MerchandiseCardError";
  }
}

const unavailableAccess = () => new MerchandiseCardError("REGISTRATION_ACCESS_UNAVAILABLE", "This registration is unavailable.", 404);
const notOpen = () => new MerchandiseCardError("MERCHANDISE_UNAVAILABLE", "Merchandise cannot be bought online for this registration.", 409);

function transaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>) {
  return runSerializableTransaction(operation, () => new MerchandiseCardError("PAYMENT_OPERATION_CONFLICT", "Another change happened at the same time. Try again.", 503, true));
}

async function resolveAccess(client: Prisma.TransactionClient, authorization: MerchandiseCardAuthorization, now: Date) {
  if (authorization.kind === "attendee-account") return authorization;
  const access = await authorizeRegistrationAccessToken(authorization.token, { now, client });
  if (!access) throw unavailableAccess();
  return access;
}

const registrationSelect = {
  id: true,
  eventId: true,
  status: true,
  confirmationCode: true,
  contactSnapshot: true,
  accountHolderPerson: { select: { firstName: true, lastName: true, normalizedEmail: true, phone: true } },
  event: { select: { billingMode: true } },
  clubRegistration: { select: { id: true } },
  groupRegistration: { select: { id: true } },
  publicFormSubmission: { select: { formVersion: { select: { definition: true } } } },
} satisfies Prisma.RegistrationSelect;

/** The registration and catalog, or null when merchandise cannot be bought online for it. */
async function openRegistration(client: Prisma.TransactionClient, access: { registrationId: string; eventId: string }, configuration: SquareRuntimeConfiguration) {
  if (!configuration.paymentConfigured) return null;
  const settings = await client.merchandiseCatalog.findUnique({ where: { eventId: access.eventId }, select: { isEnabled: true, status: true, onlinePaymentEnabled: true } });
  if (!settings?.onlinePaymentEnabled || !settings.isEnabled || settings.status !== "APPROVED") return null;
  const registration = await client.registration.findUnique({ where: { id: access.registrationId }, select: registrationSelect });
  if (
    !registration
    || registration.eventId !== access.eventId
    || (registration.status !== "SUBMITTED" && registration.status !== "CONFIRMED")
    // Merchandise is offered to individual registrations only (#146); church-billed events take no card payment.
    || registration.clubRegistration
    || registration.groupRegistration
    || registration.event.billingMode === "DEFERRED_ORGANIZATION_INVOICE"
  ) return null;
  return registration;
}

type OpenRegistration = NonNullable<Awaited<ReturnType<typeof openRegistration>>>;

function formDefinition(registration: OpenRegistration) {
  return registration.publicFormSubmission?.formVersion.definition ?? null;
}

function contact(registration: OpenRegistration) {
  const snapshot = registration.contactSnapshot && typeof registration.contactSnapshot === "object" && !Array.isArray(registration.contactSnapshot)
    ? registration.contactSnapshot as Record<string, unknown>
    : {};
  const text = (value: unknown, fallback: string) => (typeof value === "string" && value.trim() ? value.trim() : fallback);
  const person = registration.accountHolderPerson;
  return {
    givenName: text(snapshot.firstName, person.firstName),
    familyName: text(snapshot.lastName, person.lastName),
    email: text(snapshot.email, person.normalizedEmail ?? ""),
    phone: text(snapshot.phone, person.phone ?? ""),
  };
}

const quotedLines = { select: { variantId: true, productNameSnapshot: true, variantLabelSnapshot: true, quantity: true, lineTotalCents: true, feePolicySnapshot: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } satisfies Prisma.MerchandiseOrder$linesArgs;

function orderQuote(registration: OpenRegistration, order: { subtotalCents: number; taxCents: number; lines: Array<{ feePolicySnapshot: string; lineTotalCents: number }> }) {
  const feeCents = merchandiseCardFeeCents(formDefinition(registration), order.lines);
  return { subtotalCents: order.subtotalCents, feeCents, totalCents: order.subtotalCents + order.taxCents + feeCents };
}

async function planPurchase(client: Prisma.TransactionClient, registration: OpenRegistration, lines: RequestedMerchandiseLine[], clientRequestId: string, now: Date) {
  const catalog = await getMerchandiseCatalogForProjection(registration.eventId, {}, client);
  const sold = await soldByVariant(client, [...new Set(lines.map((line) => line.variantId))]);
  const person = contact(registration);
  return planRegistrationMerchandiseOrder(catalog, sold, {
    eventId: registration.eventId,
    registrationId: registration.id,
    purchaserSnapshot: { name: `${person.givenName} ${person.familyName}`.trim(), email: person.email, confirmationCode: registration.confirmationCode },
    lines,
    clientRequestId,
  }, now.toISOString());
}

export type MerchandiseCardOrderView = {
  id: string;
  status: string;
  statusWord: string;
  lines: Array<{ productName: string; variantLabel: string; quantity: number; lineTotalCents: number }>;
  totalCents: number;
  /** Set for an unpaid order that can be paid by card now: what that payment would be. */
  payable: { feeCents: number; totalCents: number } | null;
  confirming: boolean;
};

export type MerchandiseCardView =
  | { available: false }
  | {
      available: true;
      offer: PublicMerchandiseOffer | null;
      orders: MerchandiseCardOrderView[];
      square: NonNullable<ReturnType<typeof publicSquareConfiguration>>;
      billingContact: ReturnType<typeof contact>;
    };

/** What the registrant's own page shows. `available: false` (nothing rendered) unless online merchandise is open. */
export async function getMerchandiseCardView(authorization: MerchandiseCardAuthorization, options: { now?: Date; configuration?: SquareRuntimeConfiguration } = {}): Promise<MerchandiseCardView> {
  const now = options.now ?? new Date();
  const configuration = options.configuration ?? getSquareConfiguration();
  return transaction(async (tx) => {
    const access = await resolveAccess(tx, authorization, now);
    const registration = await openRegistration(tx, access, configuration);
    const square = publicSquareConfiguration(configuration);
    if (!registration || !square) return { available: false as const };
    await releaseStaleMerchandisePayments(tx, registration.eventId, now);
    const catalog = await getMerchandiseCatalogForProjection(registration.eventId, {}, tx);
    const sold = await soldByVariant(tx, catalog.products.flatMap((product) => product.variants.map((variant) => variant.id)));
    const orders = await tx.merchandiseOrder.findMany({
      where: { eventId: registration.eventId, registrationId: registration.id, status: { not: "CANCELLED" } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, status: true, subtotalCents: true, taxCents: true, totalCents: true, lines: quotedLines, cardPayments: { where: { status: { in: ["PROCESSING", "PENDING"] } }, select: { id: true } } },
    });
    const inFlight = await tx.merchandiseCardPayment.count({ where: { activeRegistrationKey: registration.id } });
    return {
      available: true as const,
      offer: buildPublicMerchandiseOffer(catalog, sold, now.toISOString(), await merchandiseArtworkUrl(tx, registration.eventId)),
      orders: orders.map((order) => {
        const quote = orderQuote(registration, order);
        const payable = order.status === "PENDING" && inFlight === 0 && quote.totalCents > 0 ? { feeCents: quote.feeCents, totalCents: quote.totalCents } : null;
        return {
          id: order.id,
          status: order.status,
          statusWord: merchandiseOrderStatusWords[order.status],
          lines: order.lines.map((line) => ({ productName: line.productNameSnapshot, variantLabel: line.variantLabelSnapshot, quantity: line.quantity, lineTotalCents: line.lineTotalCents })),
          totalCents: order.totalCents,
          payable,
          confirming: order.cardPayments.length > 0,
        };
      }),
      square,
      billingContact: contact(registration),
    };
  });
}

/** Whether the registrant's page should offer merchandise at all. */
export async function merchandiseCardAvailable(registrationId: string, configuration = getSquareConfiguration()) {
  if (!configuration.paymentConfigured) return false;
  const found = await getPrisma().registration.findUnique({ where: { id: registrationId }, select: { eventId: true } });
  return Boolean(found && await openRegistration(getPrisma(), { registrationId, eventId: found.eventId }, configuration));
}

/** The server's price for a cart, before anything is held or saved. */
export async function quoteMerchandisePurchase(authorization: MerchandiseCardAuthorization, lines: RequestedMerchandiseLine[], options: { now?: Date; configuration?: SquareRuntimeConfiguration } = {}) {
  const now = options.now ?? new Date();
  const configuration = options.configuration ?? getSquareConfiguration();
  return transaction(async (tx) => {
    const access = await resolveAccess(tx, authorization, now);
    const registration = await openRegistration(tx, access, configuration);
    if (!registration) throw notOpen();
    const draft = await planPurchase(tx, registration, lines, "quote", now);
    return orderQuote(registration, { subtotalCents: draft.subtotalCents, taxCents: draft.taxCents, lines: draft.lines });
  });
}

const paymentSelect = {
  id: true, orderId: true, eventId: true, environment: true, requestFingerprint: true, providerIdempotencyKey: true,
  amountCents: true, feeCents: true, status: true, providerPaymentId: true, failureCode: true, failureMessage: true, createdAt: true, lastRequestedAt: true,
  order: { select: { registrationId: true } },
} satisfies Prisma.MerchandiseCardPaymentSelect;
type PaymentRow = Prisma.MerchandiseCardPaymentGetPayload<{ select: typeof paymentSelect }>;

async function preparePayment(
  tx: Prisma.TransactionClient,
  authorization: MerchandiseCardAuthorization,
  input: MerchandisePayInput,
  configuration: SquareRuntimeConfiguration,
  now: Date,
): Promise<{ callProvider: boolean; held?: boolean; givenUp?: boolean; payment: PaymentRow }> {
  const access = await resolveAccess(tx, authorization, now);
  const fingerprint = merchandiseRequestFingerprint(input);
  await releaseStaleMerchandisePayments(tx, access.eventId, now);
  const existing = await tx.merchandiseCardPayment.findUnique({ where: { clientIdempotencyKey: input.idempotencyKey }, select: paymentSelect });
  if (existing) {
    if (existing.order.registrationId !== access.registrationId || existing.environment !== configuration.environment || existing.requestFingerprint !== fingerprint) {
      throw new MerchandiseCardError("PAYMENT_IDEMPOTENCY_CONFLICT", "That payment request key belongs to a different operation. Reload the page.", 409);
    }
    // Given up as unconfirmed: Square is asked about it (outside this transaction) before anything is said.
    if (existing.status === "CANCELED" && existing.failureCode === "NOT_CONFIRMED") return { callProvider: false, givenUp: true, payment: existing };
    if (existing.status === "FAILED" || existing.status === "CANCELED") {
      throw new MerchandiseCardError("PAYMENT_ATTEMPT_FAILED", "That payment attempt has finished. Start a new payment.", 422);
    }
    if (existing.status !== "PROCESSING") return { callProvider: false, payment: existing };
    // Switched off or cancelled since the first try: no new charge is sent. The row stays, so a webhook for the
    // first request is still recorded.
    if (!await openRegistration(tx, access, configuration)) return { callProvider: false, held: true, payment: existing };
    await assertOpenForMoney(tx, access.eventId);
    await tx.merchandiseCardPayment.update({ where: { id: existing.id }, data: { requestCount: { increment: 1 }, lastRequestedAt: now } });
    return { callProvider: true, payment: existing };
  }

  const registration = await openRegistration(tx, access, configuration);
  if (!registration) throw notOpen();
  await assertOpenForMoney(tx, registration.eventId);
  // One merchandise card payment at a time per registration, so two tabs cannot buy or pay twice.
  if (await tx.merchandiseCardPayment.count({ where: { activeRegistrationKey: registration.id } })) {
    throw new MerchandiseCardError("PAYMENT_IN_PROGRESS", "A merchandise payment is already being confirmed. Wait for its result before trying again.", 409, true);
  }

  let order: { id: string; subtotalCents: number; taxCents: number; lines: Array<{ feePolicySnapshot: string; lineTotalCents: number }> };
  if (input.orderId) {
    // Scoped to this registration: another registration's order id is the same as no order. Locked against staff actions.
    await tx.$queryRaw`SELECT "id" FROM "MerchandiseOrder" WHERE "id" = ${input.orderId} AND "registrationId" = ${registration.id} FOR UPDATE`;
    const found = await tx.merchandiseOrder.findFirst({
      where: { id: input.orderId, eventId: registration.eventId, registrationId: registration.id },
      select: { id: true, status: true, subtotalCents: true, taxCents: true, lines: quotedLines },
    });
    if (!found || found.status === "CANCELLED") throw new MerchandiseCardError("ORDER_NOT_FOUND", "That merchandise order was not found.", 404);
    if (found.status !== "PENDING") throw new MerchandiseCardError("ORDER_ALREADY_PAID", "That order is already settled.", 409);
    order = found;
  } else {
    const lines = input.lines!;
    // Same fixed-order row lock as ordering with a registration, so two buyers cannot both take the last item.
    const variantIds = [...new Set(lines.map((line) => line.variantId))].sort();
    await tx.$queryRaw(Prisma.sql`SELECT v."id" FROM "MerchandiseProductVariant" v JOIN "MerchandiseProduct" p ON p."id" = v."productId" WHERE v."id" IN (${Prisma.join(variantIds)}) AND p."eventId" = ${registration.eventId} ORDER BY v."id" FOR UPDATE OF v`);
    const draft = await planPurchase(tx, registration, lines, `${purchaseOrderRequestPrefix}${input.idempotencyKey}`, now);
    const created = await tx.merchandiseOrder.create({
      data: {
        eventId: draft.eventId,
        registrationId: draft.registrationId,
        purchaserSnapshot: draft.purchaserSnapshot as Prisma.InputJsonValue,
        clientRequestId: draft.clientRequestId,
        requestFingerprint: draft.requestFingerprint,
        subtotalCents: draft.subtotalCents,
        feeCents: 0,
        taxCents: draft.taxCents,
        totalCents: draft.totalCents,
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
      select: { id: true },
    });
    order = { id: created.id, subtotalCents: draft.subtotalCents, taxCents: draft.taxCents, lines: draft.lines };
  }

  const quote = orderQuote(registration, order);
  if (quote.totalCents <= 0) throw new MerchandiseCardError("MERCHANDISE_UNAVAILABLE", "No card payment is due for this order.", 409);
  if (quote.totalCents !== input.expectedTotalCents) {
    // Thrown inside the transaction, so a new order is not saved and nothing is held.
    throw new MerchandiseCardError("PRICE_CHANGED", "The price changed. Check the new total and pay again.", 409);
  }
  const payment = await tx.merchandiseCardPayment.create({
    data: {
      orderId: order.id,
      eventId: registration.eventId,
      environment: configuration.environment,
      clientIdempotencyKey: input.idempotencyKey,
      providerIdempotencyKey: merchandiseProviderIdempotencyKey(registration.id, input.idempotencyKey),
      requestFingerprint: fingerprint,
      activeRegistrationKey: registration.id,
      amountCents: quote.totalCents,
      feeCents: quote.feeCents,
      lastRequestedAt: now,
    },
    select: paymentSelect,
  });
  await tx.auditLog.create({
    data: {
      eventId: registration.eventId, action: "MERCHANDISE_CARD_PAYMENT_STARTED", entityType: "MerchandiseOrder", entityId: order.id, correlationId: randomUUID(),
      summary: `Started a Square ${configuration.environment} card payment for a merchandise order.`,
      metadata: { merchandiseCardPaymentId: payment.id, amountCents: quote.totalCents, feeCents: quote.feeCents, environment: configuration.environment },
    },
  });
  return { callProvider: true, payment };
}

async function assertOpenForMoney(tx: Prisma.TransactionClient, eventId: string) {
  try {
    await assertEventOpenForMoney(tx, eventId, "attendee");
  } catch (error) {
    if (error instanceof EventClosedError) throw new MerchandiseCardError("EVENT_CLOSED", error.message, 409);
    throw error;
  }
}

type ProviderPayment = Pick<SquarePaymentResult, "id" | "status" | "amountCents" | "currency">;

/** Records that Square holds money this order cannot simply absorb, and pages staff. Refunding stays a human action. */
async function flagForReview(tx: Prisma.TransactionClient, payment: { id: string; orderId: string; eventId: string }, reason: MerchandiseReviewReason, provider: ProviderPayment): Promise<Alert> {
  await tx.merchandiseCardPayment.update({ where: { id: payment.id }, data: { needsReviewReason: reason } });
  await tx.auditLog.create({
    data: {
      eventId: payment.eventId, action: "MERCHANDISE_CARD_PAYMENT_NEEDS_REVIEW", entityType: "MerchandiseOrder", entityId: payment.orderId, correlationId: randomUUID(),
      summary: `A merchandise card payment needs review: ${merchandiseReviewWords[reason]}.`,
      metadata: { priority: "HIGH", merchandiseCardPaymentId: payment.id, providerPaymentId: provider.id, amountCents: provider.amountCents, reason },
    },
  });
  return {
    key: `payments.merchandise-review.${provider.id}`,
    severity: "URGENT",
    summary: "A merchandise card payment needs review",
    detail: `Square payment ${provider.id} for ${(provider.amountCents / 100).toFixed(2)} USD: ${merchandiseReviewWords[reason]}. Check the order and refund what is not owed in Square.`,
    context: { orderId: payment.orderId, providerPaymentId: provider.id, reason },
  };
}

/** Whether a cancelled order can take its items back: only one this flow released (never one staff cancelled). */
async function canRestoreReleasedOrder(tx: Prisma.TransactionClient, order: { id: string; eventId: string; clientRequestId: string }) {
  if (!isPurchaseOrder(order.clientRequestId)) return false;
  if (await tx.merchandiseOrderStatusChange.count({ where: { orderId: order.id, action: "CANCEL" } })) return false;
  const lines = await tx.merchandiseOrderLine.findMany({ where: { orderId: order.id }, select: { variantId: true, quantity: true, availabilityId: true } });
  const variantIds = lines.flatMap((line) => (line.variantId ? [line.variantId] : []));
  if (variantIds.length !== lines.length) return false;
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "MerchandiseProductVariant" WHERE "id" IN (${Prisma.join([...variantIds].sort())}) ORDER BY "id" FOR UPDATE`);
  const sold = await soldByVariant(tx, variantIds);
  const current = await tx.merchandiseVariantAvailability.findMany({ where: { variantId: { in: variantIds }, isActive: true }, select: { variantId: true, inventoryPolicy: true, inventoryQuantity: true } });
  return lines.every((line) => {
    const availability = current.find((row) => row.variantId === line.variantId);
    if (!availability) return false;
    return availability.inventoryPolicy !== "TRACKED" || (availability.inventoryQuantity ?? 0) - (sold.get(line.variantId!) ?? 0) >= line.quantity;
  });
}

/**
 * Applies what Square says about a payment, from the direct answer or the webhook, in either order and any number of
 * times: an order is completed once. A terminal success is never undone and an older "still pending" is ignored.
 */
async function applyProvider(tx: Prisma.TransactionClient, paymentId: string, provider: ProviderPayment, now: Date): Promise<{ status: string; alerts: Alert[] }> {
  const found = await tx.merchandiseCardPayment.findUniqueOrThrow({ where: { id: paymentId }, select: { orderId: true } });
  await tx.$queryRaw`SELECT "id" FROM "MerchandiseOrder" WHERE "id" = ${found.orderId} FOR UPDATE`;
  const payment = await tx.merchandiseCardPayment.findUniqueOrThrow({ where: { id: paymentId }, select: paymentSelect });
  const state = internalPaymentState(provider.status);
  if (payment.providerPaymentId && payment.providerPaymentId !== provider.id) {
    // Only money actually taken twice needs a person; a second request that failed or is still pending does not.
    return { status: payment.status, alerts: state.attemptStatus === "SUCCEEDED" ? [await flagForReview(tx, payment, "SECOND_PAYMENT", provider)] : [] };
  }
  if (provider.amountCents !== payment.amountCents || provider.currency !== "USD") {
    return { status: payment.status, alerts: state.attemptStatus === "SUCCEEDED" ? [await flagForReview(tx, payment, "AMOUNT_MISMATCH", provider)] : [] };
  }
  if (payment.status === "SUCCEEDED") return { status: payment.status, alerts: [] };
  const terminal = payment.status === "FAILED" || payment.status === "CANCELED";
  if (terminal && state.attemptStatus !== "SUCCEEDED") return { status: payment.status, alerts: [] };

  await tx.merchandiseCardPayment.update({
    where: { id: payment.id },
    data: {
      status: state.attemptStatus,
      providerPaymentId: provider.id,
      providerStatus: provider.status,
      ...(state.terminal ? { activeRegistrationKey: null, completedAt: now } : {}),
    },
  });
  if (!state.terminal) return { status: state.attemptStatus, alerts: [] };
  if (state.attemptStatus !== "SUCCEEDED") {
    await cancelUnpaidPurchase(tx, payment.orderId, payment.eventId, payment.id);
    return { status: state.attemptStatus, alerts: [] };
  }

  const order = await tx.merchandiseOrder.findUniqueOrThrow({
    where: { id: payment.orderId },
    select: { id: true, eventId: true, registrationId: true, status: true, clientRequestId: true, subtotalCents: true, taxCents: true, registration: { select: { status: true } } },
  });
  // A success for a request that had been given up, after the registration paid or is paying again.
  const possibleDuplicate = terminal && Boolean(order.registrationId) && await tx.merchandiseCardPayment.count({
    where: {
      id: { not: payment.id },
      createdAt: { gte: payment.createdAt },
      status: { in: ["PROCESSING", "PENDING", "SUCCEEDED"] },
      order: { registrationId: order.registrationId },
    },
  }) > 0;
  const restore = order.status === "CANCELLED" && await canRestoreReleasedOrder(tx, order);
  if (order.status !== "PENDING" && !restore) {
    const reason = possibleDuplicate ? "POSSIBLE_DUPLICATE" : order.status === "CANCELLED" && isPurchaseOrder(order.clientRequestId) ? "OUT_OF_STOCK" : "ORDER_NOT_PAYABLE";
    return { status: state.attemptStatus, alerts: [await flagForReview(tx, payment, reason, provider)] };
  }
  const receiptNumber = await nextReceiptNumber(tx, order.eventId);
  await tx.merchandiseOrder.update({
    where: { id: order.id },
    data: {
      status: "PAID", paymentMethod: "CARD_REFERENCE", paymentReference: provider.id, paidAt: now, receiptNumber,
      feeCents: payment.feeCents, totalCents: order.subtotalCents + order.taxCents + payment.feeCents,
    },
  });
  await tx.auditLog.create({
    data: {
      eventId: order.eventId, action: "MERCHANDISE_ORDER_PAID_ONLINE", entityType: "MerchandiseOrder", entityId: order.id, correlationId: randomUUID(),
      summary: `A merchandise order was paid by card (receipt ${receiptNumber}).`,
      metadata: { merchandiseCardPaymentId: payment.id, providerPaymentId: provider.id, amountCents: provider.amountCents, feeCents: payment.feeCents, receiptNumber },
    },
  });
  // Square took the money whatever changed meanwhile: it is recorded as paid and flagged.
  const alerts: Alert[] = [];
  if (possibleDuplicate) alerts.push(await flagForReview(tx, payment, "POSSIBLE_DUPLICATE", provider));
  else if (order.registration?.status === "CANCELLED") alerts.push(await flagForReview(tx, payment, "REGISTRATION_CANCELLED", provider));
  else {
    try {
      await assertEventOpenForMoney(tx, order.eventId, "staff");
    } catch (error) {
      if (!(error instanceof EventClosedError)) throw error;
      alerts.push(await flagForReview(tx, payment, "EVENT_CLOSED", provider));
    }
  }
  return { status: state.attemptStatus, alerts };
}

/**
 * The webhook half. Null when the Square payment is not a merchandise payment, so the registration path handles it.
 * The payment names our row in its reference, or is already known by Square's payment id.
 */
export async function applyMerchandiseSquareWebhook(
  tx: Prisma.TransactionClient,
  payment: { id: string; status: string; reference_id?: string | undefined; amount_money: { amount: number; currency: string } },
  environment: string,
  now: Date,
) {
  const found = await tx.merchandiseCardPayment.findFirst({
    where: { environment, OR: [{ providerPaymentId: payment.id }, ...(payment.reference_id ? [{ id: payment.reference_id }] : [])] },
    select: { id: true, eventId: true },
  });
  if (!found) return null;
  const applied = await applyProvider(tx, found.id, { id: payment.id, status: payment.status, amountCents: payment.amount_money.amount, currency: payment.amount_money.currency }, now);
  return { eventId: found.eventId, ...applied };
}

async function dispatchReviewAlerts(alerts: Alert[]) {
  if (alerts.length === 0) return;
  await dispatchAlerts(alerts).catch((error) => logError("Merchandise payment alert failed.", error));
}

function paymentResult(status: string, amountCents: number) {
  const outcome = status === "SUCCEEDED" ? "SUCCEEDED" as const : status === "FAILED" || status === "CANCELED" ? "FAILED" as const : "PENDING" as const;
  return {
    status: outcome,
    amountCents,
    message: outcome === "SUCCEEDED"
      ? "Square confirmed the card payment for your merchandise."
      : outcome === "PENDING"
        ? "Square is still confirming the payment. Do not pay again."
        : "Square did not complete the payment.",
  };
}

const lookupMarginMs = 10 * 60 * 1000;
const lookupPageLimit = 10;

/** Square has no search by reference, so this reads the payments around the request and matches our row's id. */
async function findSquarePaymentByReference(configuration: SquareRuntimeConfiguration, payment: PaymentRow, list: typeof listSquarePayments) {
  const found: SquareListedPayment[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < lookupPageLimit; page += 1) {
    const batch: Awaited<ReturnType<typeof listSquarePayments>> = await list(configuration, {
      beginTime: new Date(payment.createdAt.getTime() - lookupMarginMs).toISOString(),
      endTime: new Date(payment.lastRequestedAt.getTime() + staleMerchandisePaymentMs + lookupMarginMs).toISOString(),
      cursor,
    });
    found.push(...batch.payments.filter((row) => row.referenceId === payment.id));
    cursor = batch.cursor;
    if (!cursor) break;
  }
  return found.find((row) => row.status === "COMPLETED") ?? found[0] ?? null;
}

/** A retry of a given-up request: records what Square holds for it, and never sends a charge. */
async function resolveGivenUpPayment(configuration: SquareRuntimeConfiguration, payment: PaymentRow, list: typeof listSquarePayments, now: Date) {
  const notConfirmed = () => new MerchandiseCardError("PAYMENT_NOT_CONFIRMED", merchandiseNotConfirmedMessage, 409);
  let provider: SquareListedPayment | null;
  try {
    provider = await findSquarePaymentByReference(configuration, payment, list);
  } catch (error) {
    if (!(error instanceof SquareAdapterError)) throw error;
    if (error.retryable) {
      throw new MerchandiseCardError("PAYMENT_RESULT_UNCERTAIN", "Square could not be asked about the first payment. It is safe to try again; you will not be charged twice.", 503, true);
    }
    logError("Square payment lookup for a merchandise payment failed.", error);
    throw notConfirmed();
  }
  if (!provider) throw notConfirmed();
  // A given-up row is not reopened by a payment Square has not finished.
  if (!internalPaymentState(provider.status).terminal) return paymentResult("PENDING", payment.amountCents);
  const applied = await transaction((tx) => applyProvider(tx, payment.id, provider, now));
  await dispatchReviewAlerts(applied.alerts);
  const result = paymentResult(applied.status, payment.amountCents);
  return applied.alerts.length > 0
    ? { ...result, message: "Square confirmed the card payment, but the office needs to check this order. Do not pay again." }
    : result;
}

export async function payForMerchandise(
  authorization: MerchandiseCardAuthorization,
  input: MerchandisePayInput,
  options: { now?: Date; configuration?: SquareRuntimeConfiguration; createPayment?: typeof createSquarePayment; listPayments?: typeof listSquarePayments } = {},
) {
  const now = options.now ?? new Date();
  const configuration = options.configuration ?? getSquareConfiguration();
  if (!configuration.paymentConfigured) throw notOpen();
  const prepared = await transaction((tx) => preparePayment(tx, authorization, input, configuration, now));
  const { payment } = prepared;
  if (prepared.givenUp) return resolveGivenUpPayment(configuration, payment, options.listPayments ?? listSquarePayments, now);
  if (prepared.held) {
    return {
      ...paymentResult(payment.status, payment.amountCents),
      message: "No new charge was sent, because merchandise is no longer on sale for this registration. If Square already took the first payment, it will show here.",
    };
  }
  if (!prepared.callProvider) return paymentResult(payment.status, payment.amountCents);
  const { shortName } = await loadBranding();
  let provider: SquarePaymentResult;
  try {
    provider = await (options.createPayment ?? createSquarePayment)(configuration, {
      sourceId: input.sourceId,
      idempotencyKey: payment.providerIdempotencyKey,
      amountCents: payment.amountCents,
      currency: "USD",
      locationId: configuration.locationId,
      referenceId: payment.id,
      // No confirmation code: a merchandise payment must never be matched to a registration balance.
      note: `${shortName} merchandise order`,
    });
  } catch (error) {
    if (!(error instanceof SquareAdapterError)) throw error;
    if (error.retryable) {
      throw new MerchandiseCardError("PAYMENT_RESULT_UNCERTAIN", "Square did not confirm the payment. It is safe to try again; you will not be charged twice.", 503, true);
    }
    await transaction(async (tx) => {
      const current = await tx.merchandiseCardPayment.findUniqueOrThrow({ where: { id: payment.id }, select: { status: true, providerPaymentId: true } });
      // A webhook that already knows this payment has the better answer.
      if (current.status !== "PROCESSING" || current.providerPaymentId) return;
      await tx.merchandiseCardPayment.update({
        where: { id: payment.id },
        data: { status: "FAILED", activeRegistrationKey: null, failureCode: error.providerCode ?? error.code, failureMessage: error.message.slice(0, 500), completedAt: now },
      });
      await cancelUnpaidPurchase(tx, payment.orderId, payment.eventId, payment.id);
    });
    throw new MerchandiseCardError("PAYMENT_DECLINED", "Square did not accept the payment. Check the card and try again.", 422);
  }
  const applied = await transaction((tx) => applyProvider(tx, payment.id, provider, now));
  await dispatchReviewAlerts(applied.alerts);
  return paymentResult(applied.status, payment.amountCents);
}
