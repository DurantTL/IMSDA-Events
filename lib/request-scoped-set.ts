import { AsyncLocalStorage } from "node:async_hooks";

/**
 * A set that lives for one request (#1643), opened by `runWithRequestContext` in `lib/request-context.ts` and read by
 * `lib/clubs-administrator-access-record.ts`. A file of its own with no imports, so code that only records or reads the
 * set never loads the request context's logging setup.
 */
// Kept on globalThis: a server bundle can hold more than one copy of this module (the database client that reads the
// set is itself shared that way), and every copy must see the same request.
const holder = globalThis as typeof globalThis & { __imsdaRequestScopedSet?: AsyncLocalStorage<Set<string>> };
const storage = (holder.__imsdaRequestScopedSet ??= new AsyncLocalStorage<Set<string>>());

export function runWithRequestScopedSet<T>(run: () => T): T {
  return storage.run(new Set<string>(), run);
}

export function currentRequestScopedSet(): Set<string> | undefined {
  return storage.getStore();
}
