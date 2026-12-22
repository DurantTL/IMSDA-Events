/** A new registration step starts at its top: otherwise a phone keeps the old scroll position, past the first questions. */
export function scrollToStepTop() {
  window.scrollTo({ top: 0 });
}
