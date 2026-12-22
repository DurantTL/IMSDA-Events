import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { createApiKeySecret } from "@/modules/external-api/secret";
import type { CreateApiKeyInput, RotateApiKeyInput } from "@/modules/external-api/schema";

/**
 * API key lifecycle (#124). Callers must already have checked that the actor is a system administrator. The full key is
 * returned by create and rotate only, and is never stored, logged or audited.
 */
export class ApiKeyError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409) {
    super(message);
    this.name = "ApiKeyError";
  }
}

const DAY_MS = 24 * 60 * 60 * 1_000;
const HOUR_MS = 60 * 60 * 1_000;

/** Every read for the screen uses this list, so the stored hash never leaves the server. */
const viewSelect = {
  id: true,
  partnerName: true,
  prefix: true,
  capabilities: true,
  expiresAt: true,
  createdAt: true,
  lastUsedAt: true,
  revokedAt: true,
  createdBy: { select: { displayName: true } },
  replacedBy: { select: { prefix: true } },
  events: { select: { event: { select: { id: true, name: true } } } },
} satisfies Prisma.ApiKeySelect;

type ViewRow = Prisma.ApiKeyGetPayload<{ select: typeof viewSelect }>;

export type ApiKeyStatus = "active" | "replaced" | "expired" | "revoked";

export type ApiKeyView = {
  id: string;
  partnerName: string;
  prefix: string;
  capabilities: string[];
  events: Array<{ id: string; name: string }>;
  status: ApiKeyStatus;
  createdAt: string;
  createdByName: string | null;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  replacedByPrefix: string | null;
};

function toView(row: ViewRow, now: Date): ApiKeyView {
  const status: ApiKeyStatus = row.revokedAt
    ? "revoked"
    : row.expiresAt <= now
      ? "expired"
      : row.replacedBy
        ? "replaced"
        : "active";
  return {
    id: row.id,
    partnerName: row.partnerName,
    prefix: row.prefix,
    capabilities: row.capabilities,
    events: row.events.map((entry) => entry.event),
    status,
    createdAt: row.createdAt.toISOString(),
    createdByName: row.createdBy?.displayName ?? null,
    expiresAt: row.expiresAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    replacedByPrefix: row.replacedBy?.prefix ?? null,
  };
}

export async function listApiKeys(now = new Date()): Promise<ApiKeyView[]> {
  const rows = await getPrisma().apiKey.findMany({ orderBy: { createdAt: "desc" }, select: viewSelect });
  return rows.map((row) => toView(row, now));
}

/** The events a new key may be tied to. */
export async function listApiKeyEventChoices() {
  return getPrisma().event.findMany({
    where: { archivedAt: null },
    orderBy: { startsAt: "desc" },
    select: { id: true, name: true },
  });
}

export async function createApiKey(input: CreateApiKeyInput, actorUserId: string, now = new Date()) {
  const eventIds = [...new Set(input.eventIds)];
  const capabilities = [...new Set(input.capabilities)];
  const expiresAt = new Date(now.getTime() + input.lifetimeDays * DAY_MS);
  const secret = createApiKeySecret();

  const row = await getPrisma().$transaction(async (tx) => {
    const found = await tx.event.count({ where: { id: { in: eventIds }, archivedAt: null } });
    if (found !== eventIds.length) {
      throw new ApiKeyError("One of those events is not available. Reload the page and choose again.", 400);
    }
    const created = await tx.apiKey.create({
      data: {
        partnerName: input.partnerName,
        prefix: secret.prefix,
        secretHash: secret.secretHash,
        capabilities,
        expiresAt,
        createdByUserId: actorUserId,
        createdAt: now,
        events: { create: eventIds.map((eventId) => ({ eventId })) },
      },
      select: viewSelect,
    });
    await writeAuditLog({
      actorUserId,
      action: "API_KEY_CREATED",
      entityType: "ApiKey",
      entityId: created.id,
      summary: `Created an API key for ${input.partnerName}.`,
      metadata: { prefix: secret.prefix, partnerName: input.partnerName, capabilities, eventIds, expiresAt: expiresAt.toISOString() },
    }, tx);
    return created;
  });

  return { key: secret.key, apiKey: toView(row, now) };
}

/**
 * A new key with a new secret and the same partner, events and capabilities. The old key keeps working for the overlap
 * (never past its own expiry), then stops.
 */
export async function rotateApiKey(apiKeyId: string, input: RotateApiKeyInput, actorUserId: string, now = new Date()) {
  const secret = createApiKeySecret();
  const expiresAt = new Date(now.getTime() + input.lifetimeDays * DAY_MS);
  const overlapEndsAt = new Date(now.getTime() + input.overlapHours * HOUR_MS);

  try {
    const row = await getPrisma().$transaction(async (tx) => {
      const old = await tx.apiKey.findUnique({
        where: { id: apiKeyId },
        select: {
          partnerName: true,
          prefix: true,
          capabilities: true,
          expiresAt: true,
          revokedAt: true,
          replacedBy: { select: { id: true } },
          events: { select: { eventId: true } },
        },
      });
      if (!old) throw new ApiKeyError("That key was not found.", 404);
      if (old.revokedAt || old.expiresAt <= now) {
        throw new ApiKeyError("That key no longer works, so it cannot be rotated. Create a new key.", 409);
      }
      if (old.replacedBy) throw new ApiKeyError("That key has already been rotated.", 409);

      const oldExpiresAt = old.expiresAt < overlapEndsAt ? old.expiresAt : overlapEndsAt;
      // Conditional on the key still being live: this also locks the row, so a revoke at the same moment cannot be missed.
      const claimed = await tx.apiKey.updateMany({
        where: { id: apiKeyId, revokedAt: null, expiresAt: { gt: now } },
        data: { expiresAt: oldExpiresAt },
      });
      if (claimed.count !== 1) throw new ApiKeyError("That key changed while you were rotating it. Reload and check.", 409);

      const eventIds = old.events.map((entry) => entry.eventId);
      const created = await tx.apiKey.create({
        data: {
          partnerName: old.partnerName,
          prefix: secret.prefix,
          secretHash: secret.secretHash,
          capabilities: old.capabilities,
          expiresAt,
          createdByUserId: actorUserId,
          createdAt: now,
          replacesKeyId: apiKeyId,
          events: { create: eventIds.map((eventId) => ({ eventId })) },
        },
        select: viewSelect,
      });
      await writeAuditLog({
        actorUserId,
        action: "API_KEY_ROTATED",
        entityType: "ApiKey",
        entityId: apiKeyId,
        summary: `Rotated the API key for ${old.partnerName}.`,
        metadata: {
          prefix: old.prefix,
          newKeyId: created.id,
          newPrefix: secret.prefix,
          capabilities: old.capabilities,
          eventIds,
          oldKeyStopsAt: oldExpiresAt.toISOString(),
          expiresAt: expiresAt.toISOString(),
        },
      }, tx);
      return created;
    });
    return { key: secret.key, apiKey: toView(row, now) };
  } catch (error) {
    // Two rotations at once: the unique `replacesKeyId` lets only one through.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ApiKeyError("That key has already been rotated.", 409);
    }
    throw error;
  }
}

/** Takes effect on the next request: authentication reads the row every time. */
export async function revokeApiKey(apiKeyId: string, actorUserId: string, now = new Date()) {
  await getPrisma().$transaction(async (tx) => {
    const key = await tx.apiKey.findUnique({ where: { id: apiKeyId }, select: { partnerName: true, prefix: true } });
    if (!key) throw new ApiKeyError("That key was not found.", 404);
    const revoked = await tx.apiKey.updateMany({
      where: { id: apiKeyId, revokedAt: null },
      data: { revokedAt: now, revokedByUserId: actorUserId },
    });
    if (revoked.count !== 1) throw new ApiKeyError("That key is already revoked.", 409);
    await writeAuditLog({
      actorUserId,
      action: "API_KEY_REVOKED",
      entityType: "ApiKey",
      entityId: apiKeyId,
      summary: `Revoked the API key for ${key.partnerName}.`,
      metadata: { prefix: key.prefix },
    }, tx);
  });
}
