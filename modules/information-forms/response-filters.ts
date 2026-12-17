import { addDays, isCalendarDate } from "@/modules/calendar/domain";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import { zonedLocalToDate } from "@/modules/events/content-countdown";

/**
 * The search and date range of a form's responses (#2219). Pure, so the server module, the pages and the tests share
 * one reading of the address. Dates are calendar days in conference time.
 */
export type ResponseFilters = { q: string; from: string; to: string; /** Only set for "open" (not handled) or "done" (handled), #2242; left out for all. */ handled?: HandledFilter };

export type HandledFilter = "open" | "done";

/** The handled filter from the address: anything but "open" or "done" means all. */
export function parseHandledFilter(value: string | string[] | null | undefined): HandledFilter | undefined {
  const text = single(value);
  return text === "open" || text === "done" ? text : undefined;
}

/** The longest staff note on a response (#2242). */
export const RESPONSE_NOTE_MAX_LENGTH = 500;

/** A note as stored: line breaks made plain, control characters dropped, ends trimmed. The page escapes it when it draws it. */
export function normalizeResponseNote(value: string): string {
  return value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
}

/** The responses that came in after a staff member last opened the form's responses (to count); with no earlier visit, all of them are new. */
export function newResponsesWhere(formId: string, lastViewedAt: Date | null) {
  return { formId, ...(lastViewedAt ? { submittedAt: { gt: lastViewedAt } } : {}) };
}

export const NO_RESPONSE_FILTERS: ResponseFilters = { q: "", from: "", to: "" };
export const RESPONSE_SEARCH_MAX_LENGTH = 80;
/** The most responses a search, a summary or an export reads at once. */
export const RESPONSE_READ_LIMIT = 20_000;

function single(value: string | string[] | null | undefined) {
  return Array.isArray(value) ? value[0] : value ?? undefined;
}

/** A search and range from raw address params. Anything that is not a real date is ignored; a reversed range is put the right way round. */
export function parseResponseFilters(raw: { q?: string | string[] | null | undefined; from?: string | string[] | null | undefined; to?: string | string[] | null | undefined; handled?: string | string[] | null | undefined }): ResponseFilters {
  const q = (single(raw.q) ?? "").trim().slice(0, RESPONSE_SEARCH_MAX_LENGTH);
  const date = (value: string | string[] | null | undefined) => {
    const text = (single(value) ?? "").trim();
    return isCalendarDate(text) ? text : "";
  };
  const from = date(raw.from);
  const to = date(raw.to);
  const handled = parseHandledFilter(raw.handled);
  const range = from && to && from > to ? { q, from: to, to: from } : { q, from, to };
  return handled ? { ...range, handled } : range;
}

export function hasResponseFilters(filters: ResponseFilters) {
  return filters.q !== "" || filters.from !== "" || filters.to !== "" || filters.handled !== undefined;
}

/** The first instant on `from` and the first instant after `to`, in conference time; either may be absent. */
export function responseDateBounds(filters: Pick<ResponseFilters, "from" | "to">): { gte?: Date; lt?: Date } {
  const gte = filters.from ? zonedLocalToDate(`${filters.from}T00:00`, CONFERENCE_TIME_ZONE) : null;
  const lt = filters.to ? zonedLocalToDate(`${addDays(filters.to, 1)}T00:00`, CONFERENCE_TIME_ZONE) : null;
  return { ...(gte ? { gte } : {}), ...(lt ? { lt } : {}) };
}

/** One answer as readable text: lists joined, yes/no for a checkbox, an address on one line. */
export function answerText(value: unknown): string {
  // A member list (#1222): one member per line of text, "name, age, level, working on".
  if (Array.isArray(value) && value.some((item) => item && typeof item === "object")) return value.map((item) => answerText(item)).join("; ");
  if (Array.isArray(value)) return value.map((item) => String(item)).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value && typeof value === "object") return Object.values(value as Record<string, unknown>).filter((part) => part !== "" && part !== null && part !== undefined).map(String).join(", ");
  return value === undefined || value === null ? "" : String(value);
}

/**
 * Whether the answers contain every word typed, each word anywhere in some answer's text (case does not matter), as the
 * other staff searches match. An empty search matches everything.
 */
export function answersMatchSearch(answers: Record<string, unknown>, search: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const texts = Object.values(answers).map((value) => answerText(value).toLowerCase());
  return words.every((word) => texts.some((text) => text.includes(word)));
}

/** The address of a responses page for these filters, view, response and page. `base` may already carry a query. */
export function responsesHref(base: string, filters: ResponseFilters, extra: { view?: string | undefined; response?: string | undefined; cursor?: string | undefined } = {}) {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.handled) params.set("handled", filters.handled);
  if (extra.view && extra.view !== "table") params.set("view", extra.view);
  if (extra.response) params.set("response", extra.response);
  if (extra.cursor) params.set("cursor", extra.cursor);
  const query = params.toString();
  if (!query) return base;
  return `${base}${base.includes("?") ? "&" : "?"}${query}`;
}

export type ResponsesView = "table" | "summary";

export function parseResponsesView(value: string | string[] | null | undefined): ResponsesView {
  return single(value) === "summary" ? "summary" : "table";
}

/** Questions whose answers are counted per choice. */
const CHOICE_TYPES = new Set(["SELECT", "RADIO", "MULTISELECT", "RANKED_CHOICE", "CHECKBOX"]);
/** Questions whose latest answers are listed. Signatures, acknowledgments and member lists only count. */
const TEXT_TYPES = new Set(["TEXT", "LONG_TEXT", "EMAIL", "PHONE", "DATE", "NUMBER", "ADDRESS", "CALCULATED"]);
export const SUMMARY_RECENT_ANSWERS = 5;
const RECENT_ANSWER_LENGTH = 200;

export type SummaryRowInput = { submittedAt: Date; answers: ReadonlyArray<{ key: string; label: string; type: string; value: unknown }> };

export type QuestionSummary = {
  key: string;
  label: string;
  type: string;
  answered: number;
  kind: "choice" | "text" | "count";
  /** For a choice question: each choice with its count and its share of the people who answered. */
  choices: Array<{ value: string; count: number; percent: number }>;
  /** True when a person may pick several choices, so the shares can add to more than 100%. */
  multiple: boolean;
  /** For a text question: the latest answers, newest first. */
  recent: string[];
};

function choiceValues(type: string, value: unknown): string[] {
  if (type === "CHECKBOX") return [value === true || value === "true" ? "Yes" : "No"];
  if (Array.isArray(value)) return value.map((item) => String(item)).filter((item) => item !== "");
  const text = String(value);
  return text === "" ? [] : [text];
}

/**
 * Per question: how many answered, the count per choice for choice questions, and the latest answers for text ones. Rows
 * must be newest first. Questions from older form versions are grouped by key, under the newest label seen, as
 * `labelAnswers` groups them. `optionsByKey` gives each choice question's choices in the form's own order, so a choice
 * nobody picked still shows with a zero.
 */
export function summarizeResponses(rows: readonly SummaryRowInput[], optionsByKey: ReadonlyMap<string, readonly string[]> = new Map()): QuestionSummary[] {
  type Working = { key: string; label: string; type: string; answered: number; counts: Map<string, number>; recent: string[] };
  const questions = new Map<string, Working>();
  for (const row of rows) {
    for (const answer of row.answers) {
      let question = questions.get(answer.key);
      if (!question) {
        question = { key: answer.key, label: answer.label, type: answer.type, answered: 0, counts: new Map(), recent: [] };
        questions.set(answer.key, question);
      }
      question.answered += 1;
      if (CHOICE_TYPES.has(question.type)) {
        for (const choice of choiceValues(question.type, answer.value)) question.counts.set(choice, (question.counts.get(choice) ?? 0) + 1);
      } else if (TEXT_TYPES.has(question.type) && question.recent.length < SUMMARY_RECENT_ANSWERS) {
        const text = answerText(answer.value).trim();
        if (text) question.recent.push(text.length > RECENT_ANSWER_LENGTH ? `${text.slice(0, RECENT_ANSWER_LENGTH - 1)}…` : text);
      }
    }
  }
  return [...questions.values()].map((question) => {
    const kind = CHOICE_TYPES.has(question.type) ? "choice" : TEXT_TYPES.has(question.type) ? "text" : "count";
    const configured = question.type === "CHECKBOX" ? ["Yes", "No"] : optionsByKey.get(question.key) ?? [];
    const order = [...configured, ...[...question.counts.keys()].filter((value) => !configured.includes(value)).sort((a, b) => (question.counts.get(b)! - question.counts.get(a)!) || a.localeCompare(b))];
    return {
      key: question.key,
      label: question.label,
      type: question.type,
      answered: question.answered,
      kind,
      choices: kind === "choice" ? order.map((value) => {
        const count = question.counts.get(value) ?? 0;
        return { value, count, percent: question.answered > 0 ? Math.round((count / question.answered) * 100) : 0 };
      }) : [],
      multiple: question.type === "MULTISELECT" || question.type === "RANKED_CHOICE",
      recent: question.recent,
    };
  });
}
