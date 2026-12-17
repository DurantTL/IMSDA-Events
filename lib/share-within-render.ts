import "server-only";

import { cache } from "react";

/**
 * Shares one answer between the several parts of a single page render that each ask the same question (the layout, the
 * page and its loaders all asking "who is this and what may they open?"). The first answer is kept for the rest of that
 * render, for a `now` within a few seconds of it; a caller whose `now` is far from it (a test, a time-travelling check)
 * gets a fresh answer. Outside a render (API routes, scripts, tests) `cache` shares nothing, so those behave as before.
 * A failed read is dropped, never kept. Only for reads: never wrap anything that writes. A render that writes and then
 * re-reads what it changed (accepting an invite, then checking the new club role) must call `forgetWithinRender` first.
 * Callers share the same answer object: never change one in place.
 * The `now` match is approximate: within a few seconds of the kept answer counts as the same moment.
 */
const SHARED_ANSWER_WINDOW_MS = 5_000;
const answersThisRender = cache(() => new Map<string, { at: number; answer: Promise<unknown> }>());

export function shareWithinRender<T>(question: string, now: Date, work: () => Promise<T>): Promise<T> {
  const memo = answersThisRender();
  const held = memo.get(question);
  if (held && Math.abs(now.getTime() - held.at) <= SHARED_ANSWER_WINDOW_MS) return held.answer as Promise<T>;
  const answer = work();
  memo.set(question, { at: now.getTime(), answer });
  answer.catch(() => { if (memo.get(question)?.answer === answer) memo.delete(question); });
  return answer;
}

/** Drops every kept answer whose question starts with `prefix`, after a write in the same render that changes it. */
export function forgetWithinRender(prefix: string) {
  const memo = answersThisRender();
  for (const question of [...memo.keys()]) if (question.startsWith(prefix)) memo.delete(question);
}
