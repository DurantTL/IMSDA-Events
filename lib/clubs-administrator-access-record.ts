import { cache } from "react";
import { currentRequestScopedSet } from "@/lib/request-scoped-set";

/**
 * Which event accesses in this request went through the Clubs Administrator role (#1643). The permission lookup records a
 * `{userId, eventId}` pair when it grants a Clubs Administrator the event administrator role on a club event; the audit
 * write marks a row whose pair is recorded, synchronously, with no database query (a query there would need a second pool
 * connection inside the caller's transaction).
 *
 * Where it is kept:
 * - Route handlers wrapped by `withRequestContext` (including `mealRoute`): in a request-scoped set (AsyncLocalStorage,
 *   opened by `runWithRequestContext`), which follows the request through every await, transaction callback and repository.
 * - Server components, within one render: in a React `cache()` set, which React scopes to that render.
 * - Anywhere else (a handler not wrapped by `withRequestContext`, a server action (none exist today; Next runs them outside a
 *   render, so `cache()` returns a new set on every call), a script, a background job): nothing is kept, so a row is written
 *   unmarked. A missing marker therefore does not prove the access came from a real staff membership.
 */
const renderScoped = cache(() => new Set<string>());

function store(): Set<string> {
  return currentRequestScopedSet() ?? renderScoped();
}

const key = (userId: string, eventId: string) => `${userId}:${eventId}`;

export function recordClubsAdministratorAccess(userId: string, eventId: string): void {
  store().add(key(userId, eventId));
}

export function wasClubsAdministratorAccess(userId: string, eventId: string): boolean {
  return store().has(key(userId, eventId));
}

const youthKey = (userId: string, eventId: string) => `youth:${userId}:${eventId}`;

/** The same record for event access that went through the Youth Admin role on a Camp Heritage event. */
export function recordYouthAdministratorAccess(userId: string, eventId: string): void {
  store().add(youthKey(userId, eventId));
}

export function wasYouthAdministratorAccess(userId: string, eventId: string): boolean {
  return store().has(youthKey(userId, eventId));
}

const unionEventKey = (userId: string, eventId: string) => `union:${userId}:${eventId}`;
const unionActorKey = (userId: string) => `union-actor:${userId}`;

/** The same record for event access that went through the Union Admin role (#2365). */
export function recordUnionAdministratorAccess(userId: string, eventId: string): void {
  store().add(unionEventKey(userId, eventId));
}

export function wasUnionAdministratorAccess(userId: string, eventId: string): boolean {
  return store().has(unionEventKey(userId, eventId));
}

/** That this person was let into something because they are a Union Admin, on an event or not. */
export function recordUnionAdministratorActor(userId: string): void {
  store().add(unionActorKey(userId));
}

export function wasUnionAdministratorActor(userId: string): boolean {
  return store().has(unionActorKey(userId));
}
