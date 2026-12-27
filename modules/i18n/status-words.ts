import { uiWord, type UiWords } from "@/lib/ui-words";

/**
 * A registration status or money label in the page's language (#2057): a fixed word, "Waitlisted · position 3", or an
 * amount line ("$5.00 remaining", "Estimated total $5.00"). Null when there is no line for it, such as the cancellation
 * sentences, which stay English. With no words (an English page) the text is returned as it is.
 */
export function sharedStatus(words: UiWords | null, text: string): string | null {
  if (!words) return text;
  if (words[text]) return words[text]!;
  let match = /^Waitlisted · position (\d+)$/.exec(text);
  if (match) return uiWord(words, "Waitlisted · position {position}", { position: match[1]! });
  match = /^(\$[\d,.]+) remaining$/.exec(text);
  if (match) return uiWord(words, "{amount} remaining", { amount: match[1]! });
  match = /^Estimated total (\$[\d,.]+)$/.exec(text);
  if (match) return uiWord(words, "Estimated total {amount}", { amount: match[1]! });
  return null;
}
