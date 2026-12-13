import "server-only";

import type { InformationFormTarget } from "@/modules/information-forms/domain";
import { parseStoredInformationFormDefinition } from "@/modules/information-forms/definition";
import { InformationFormError } from "@/modules/information-forms/errors";
import { getInformationForm } from "@/modules/information-forms/repository";
import { getInformationFormResponse, listInformationFormResponses, memberListFieldKeys, resolveResponseSelection, summarizeInformationFormResponses } from "@/modules/information-forms/responses";
import { NO_RESPONSE_FILTERS, type ResponseFilters, type ResponsesView } from "@/modules/information-forms/response-filters";

export const RESPONSES_PAGE_SIZE = 50;

/**
 * Everything the staff responses pages show (#1150), read through the same target-scoped queries as the staff APIs, so
 * a form or response from another scope or event is "not found" (null here). The caller has already authorized staff.
 */
export async function loadInformationFormResponsesPage(target: InformationFormTarget, formId: string, options: { responseId?: string; cursor?: string; filters?: ResponseFilters; view?: ResponsesView }) {
  try {
    const form = await getInformationForm(target, formId);
    const filters = options.filters ?? NO_RESPONSE_FILTERS;
    const summaryView = options.view === "summary";
    // The search is run once; the list, the neighbours and the summary all read the same selection.
    const selection = await resolveResponseSelection(formId, filters);
    // The summary replaces the table, so the table's page is read only for the table view.
    const page = await listInformationFormResponses(target, formId, { limit: summaryView ? 1 : RESPONSES_PAGE_SIZE, filters, selection, ...(options.cursor && !summaryView ? { cursor: options.cursor } : {}) });
    const summary = summaryView ? await summarizeInformationFormResponses(target, formId, filters, selection) : null;
    const selected = options.responseId
      ? await getInformationFormResponse(target, formId, options.responseId, { filters, selection, neighbours: true }).catch((error: unknown) => {
        if (error instanceof InformationFormError && error.code === "RESPONSE_NOT_FOUND") return null;
        throw error;
      })
      : null;
    const hasMemberList = form.versions.some((version) => version.status !== "DRAFT" && memberListFieldKeys(parseStoredInformationFormDefinition(version.definition)).length > 0);
    return { name: form.name, hasMemberList, total: page.total, allTotal: page.allTotal, searchCapped: selection.searchCapped, rows: summaryView ? [] : page.responses, nextCursor: summaryView ? null : page.nextCursor, selected, summary };
  } catch (error) {
    if (error instanceof InformationFormError && error.code === "FORM_NOT_FOUND") return null;
    throw error;
  }
}
