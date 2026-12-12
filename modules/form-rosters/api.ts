import "server-only";

import { z } from "zod";
import { AccessDeniedError } from "@/modules/access/authorization";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import type { InformationFormAuthorization } from "@/modules/information-forms/api";
import { FormRosterError } from "@/modules/form-rosters/errors";
import { addRosterEntries, createRoster, deleteRoster, getRoster, listRosters, removeRosterEntry, resolvePickedPeople, searchPeopleForRoster } from "@/modules/form-rosters/repository";
import { addRosterEntriesSchema, createRosterSchema, parseRosterPerson, parseRosterText, peopleSearchSchema, ROSTER_MAX_ENTRIES } from "@/modules/form-rosters/domain";
import { logError } from "@/lib/logger";

/**
 * The staff route handlers for saved people lists (#2185), shared by the system-admin routes (general lists) and the event routes
 * (event lists, MANAGE_FORMS). A route supplies only `authorize`, the same one the information forms use. A list is personal data:
 * nothing runs before `authorize` succeeds, every query is limited to its target, every answer is `no-store`, and picking people
 * from the directory is for system administrators only.
 */

const noStore = { "Cache-Control": "private, no-store, max-age=0" };

function failure(error: unknown) {
  if (error instanceof z.ZodError) return Response.json({ error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "The request is not valid." }, { status: 400, headers: noStore });
  if (error instanceof AccessDeniedError) return Response.json({ error: error.code, message: error.message }, { status: error.status, headers: noStore });
  if (error instanceof FormRosterError) return Response.json({ error: error.code, message: error.message }, { status: error.status, headers: noStore });
  logError("People list request failed", error);
  return Response.json({ error: "FORM_ROSTER_REQUEST_FAILED", message: "The people list request could not be completed." }, { status: 500, headers: noStore });
}

async function readJson(request: Request) {
  try {
    return await request.json();
  } catch {
    throw new FormRosterError("INVALID_REQUEST", "The request body must be valid JSON.");
  }
}

export function formRosterHandlers<P>(authorize: (params: P) => Promise<InformationFormAuthorization>) {
  type ListParams = P & { rosterId: string };
  type EntryParams = ListParams & { entryId: string };

  async function read(params: P, work: (access: InformationFormAuthorization) => Promise<Response>) {
    try {
      return await work(await authorize(params));
    } catch (error) {
      return failure(error);
    }
  }

  async function write(request: Request, params: P, work: (access: InformationFormAuthorization, request: Request) => Promise<Response>) {
    const originError = rejectCrossOriginRequest(request);
    if (originError) return originError;
    try {
      return await work(await authorize(params), request);
    } catch (error) {
      return failure(error);
    }
  }

  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });

  return {
    list: (_request: Request, params: P) => read(params, async ({ target }) => json({ rosters: await listRosters(target) })),
    create: (request: Request, params: P) => write(request, params, async ({ userId, target }, req) => {
      const input = createRosterSchema.parse(await readJson(req));
      return json({ roster: await createRoster(target, userId, input.name) }, 201);
    }),
    get: (_request: Request, params: ListParams) => read(params, async ({ target }) => json({ roster: await getRoster(target, params.rosterId) })),
    remove: (request: Request, params: ListParams) => write(request, params, async ({ userId, target }) => {
      await deleteRoster(target, userId, params.rosterId);
      return json({ ok: true });
    }),
    addEntries: (request: Request, params: ListParams) => write(request, params, async ({ userId, target, isSystemAdmin }, req) => {
      const input = addRosterEntriesSchema.parse(await readJson(req));
      let additions;
      let skipped: Array<{ line: number; reason: string }> = [];
      if ("text" in input) {
        const parsed = parseRosterText(input.text);
        if (parsed.people.length > ROSTER_MAX_ENTRIES) throw new FormRosterError("ROSTER_FULL", `A people list holds at most ${ROSTER_MAX_ENTRIES} people.`);
        additions = parsed.people.map((person) => ({ ...person, source: "PASTED" as const }));
        skipped = parsed.skipped.slice(0, 50);
      } else if ("email" in input) {
        const parsed = parseRosterPerson(input);
        if (!parsed.ok) throw new FormRosterError("INVALID_REQUEST", parsed.message);
        additions = [{ ...parsed.person, source: "MANUAL" as const }];
      } else {
        // The directory lists everyone, so only a system administrator may pick from it, whatever the list's scope.
        if (!isSystemAdmin) throw new AccessDeniedError("Only a system administrator can add people from the directory.", 403, "PERMISSION_DENIED");
        additions = await resolvePickedPeople(input.people);
      }
      const result = await addRosterEntries(target, userId, params.rosterId, additions);
      return json({ ...result, skipped, roster: await getRoster(target, params.rosterId) });
    }),
    removeEntry: (request: Request, params: EntryParams) => write(request, params, async ({ userId, target }) => {
      await removeRosterEntry(target, userId, params.rosterId, params.entryId);
      return json({ roster: await getRoster(target, params.rosterId) });
    }),
    searchPeople: (request: Request, params: P) => read(params, async ({ isSystemAdmin }) => {
      if (!isSystemAdmin) throw new AccessDeniedError("Only a system administrator can search the people directory.", 403, "PERMISSION_DENIED");
      const { q } = peopleSearchSchema.parse(Object.fromEntries(new URL(request.url).searchParams));
      return json({ people: await searchPeopleForRoster(q) });
    }),
  };
}
