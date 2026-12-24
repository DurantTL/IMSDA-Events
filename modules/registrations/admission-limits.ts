import "server-only";

import { Prisma } from "@prisma/client";
import { countsTowardCapacity } from "@/modules/meals/domain";

/**
 * The meal services and merchandise sizes that would be over their limit if this cancelled or waitlisted registration
 * became active again, one plain sentence each. Read inside the status change's transaction, under the same row locks
 * meal and merchandise orders take.
 */
export async function admissionOverLimits(tx: Prisma.TransactionClient, registrationId: string) {
  return [
    ...await mealServicesOverCapacity(tx, registrationId),
    ...await merchandiseOverStock(tx, registrationId),
  ];
}

function sumBy<T>(rows: readonly T[], key: (row: T) => string | null, quantity: (row: T) => number) {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const id = key(row);
    if (id) totals.set(id, (totals.get(id) ?? 0) + quantity(row));
  }
  return [...totals].sort(([left], [right]) => left.localeCompare(right));
}

async function mealServicesOverCapacity(tx: Prisma.TransactionClient, registrationId: string) {
  const selections = await tx.eventMealSelection.findMany({
    where: { registrationId, status: "ACTIVE", serviceId: { not: null } },
    select: { serviceId: true, quantity: true },
  });
  const messages: string[] = [];
  for (const [serviceId, needed] of sumBy(selections, (row) => row.serviceId, (row) => row.quantity)) {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "EventMealService" WHERE "id" = ${serviceId} FOR UPDATE`);
    const service = await tx.eventMealService.findUnique({ where: { id: serviceId }, select: { name: true, capacity: true, status: true } });
    if (!service || service.capacity === null || service.status === "CANCELLED") continue;
    // The registration is not live yet, so its own meals are not in this count.
    const taken = await tx.eventMealSelection.aggregate({ where: { serviceId, ...countsTowardCapacity }, _sum: { quantity: true } });
    const left = service.capacity - (taken._sum.quantity ?? 0);
    if (needed > left) messages.push(`${service.name}: ${Math.max(0, left)} of ${service.capacity} meals left, this registration needs ${needed}.`);
  }
  return messages;
}

const heldOrderStatuses = ["PENDING", "PAID", "COMPED"] as const;

async function merchandiseOverStock(tx: Prisma.TransactionClient, registrationId: string) {
  const lines = await tx.merchandiseOrderLine.findMany({
    where: { variantId: { not: null }, order: { registrationId, status: { in: [...heldOrderStatuses] } } },
    select: { variantId: true, quantity: true, productNameSnapshot: true, variantLabelSnapshot: true },
  });
  const messages: string[] = [];
  for (const [variantId, needed] of sumBy(lines, (row) => row.variantId, (row) => row.quantity)) {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "MerchandiseProductVariant" WHERE "id" = ${variantId} FOR UPDATE`);
    const terms = await tx.merchandiseVariantAvailability.findFirst({
      where: { variantId, isActive: true },
      select: { inventoryPolicy: true, inventoryQuantity: true },
    });
    if (!terms || terms.inventoryPolicy !== "TRACKED") continue;
    // Everyone else's units, counted as the shop counts them: a waitlisted order holds stock, a cancelled one does not.
    const others = await tx.merchandiseOrderLine.aggregate({
      where: {
        variantId,
        order: {
          status: { in: [...heldOrderStatuses] },
          OR: [{ registrationId: null }, { registrationId: { not: registrationId }, registration: { status: { not: "CANCELLED" } } }],
        },
      },
      _sum: { quantity: true },
    });
    const stock = terms.inventoryQuantity ?? 0;
    const left = stock - (others._sum.quantity ?? 0);
    const line = lines.find((row) => row.variantId === variantId)!;
    if (needed > left) messages.push(`${line.productNameSnapshot} (${line.variantLabelSnapshot}): ${Math.max(0, left)} of ${stock} left, this registration needs ${needed}.`);
  }
  return messages;
}
