import { randomBytes } from "node:crypto";
import {
  REGISTRATION_MANAGE_API_SENTINEL,
  REGISTRATION_MANAGE_LINK_SENTINEL,
} from "@/modules/communications/manage-link";

const SENTINELS = [REGISTRATION_MANAGE_LINK_SENTINEL, REGISTRATION_MANAGE_API_SENTINEL];

const hasSentinel = (value: string) => SENTINELS.some((sentinel) => value.includes(sentinel));

const removeSentinels = (value: string) => SENTINELS.reduce((text, sentinel) => text.replaceAll(sentinel, ""), value);

/** The one image a private link may reach: the check-in pass picture (see `message-blocks.ts`). */
const PASS_IMAGE_PATTERN = new RegExp(
  `^${REGISTRATION_MANAGE_API_SENTINEL}/attendee-passes/[A-Za-z0-9_%-]+/qr\\?format=png$`,
);

const TAG_PATTERN = /<([a-zA-Z][a-zA-Z0-9]*)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const ATTRIBUTE_PATTERN = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(\s*=\s*)(?:"([^"]*)"|'([^']*)')/g;

/**
 * The text of an allowed value, with its one leading placeholder swapped for a marker; `null` when the value is not a
 * place a placeholder may stay.
 */
function keepAllowedValue(tag: string, name: string, value: string, markers: Markers): string | null {
  const decoded = value.trim();
  if (tag === "img" && name === "src" && PASS_IMAGE_PATTERN.test(decoded)) {
    return decoded.replace(REGISTRATION_MANAGE_API_SENTINEL, markers.api);
  }
  if ((tag === "a" || tag === "area") && name === "href" && decoded.startsWith(REGISTRATION_MANAGE_LINK_SENTINEL)) {
    // The page link must be the whole address or its start.
    const rest = decoded.slice(REGISTRATION_MANAGE_LINK_SENTINEL.length);
    if (!hasSentinel(rest)) return `${markers.link}${rest}`;
  }
  return null;
}

type Markers = { link: string; api: string };

/** Removes every placeholder until none is left, so pieces left side by side cannot join into a new one. */
function removeAllSentinels(value: string) {
  let text = value;
  while (hasSentinel(text)) text = removeSentinels(text);
  return text;
}

/**
 * Run on a message body before delivery swaps its private-link placeholders for real addresses. A placeholder is kept
 * only where it is meant to go: the page link in an `href`, and the exact check-in pass picture address in an `img`
 * `src`. Each of those is first swapped for a one-time marker; then every placeholder left anywhere in the text (another
 * image address, an attribute name or value, a `srcset`, a CSS `url()` or `@import`, a `style` block, a tag that does not
 * parse) is removed, and the markers are put back. So whatever the markup looks like, only the two allowed places can
 * be resolved to a real address later.
 */
export function removeUnsafeLinkPlaceholders(html: string): string {
  if (!hasSentinel(html)) return html;
  const nonce = randomBytes(16).toString("hex");
  const markers: Markers = { link: `__IMSDA_KEEP_LINK_${nonce}__`, api: `__IMSDA_KEEP_API_${nonce}__` };
  const marked = html.replace(TAG_PATTERN, (tagText, rawTag: string, attributes: string) => {
    if (!hasSentinel(attributes)) return tagText;
    const tag = rawTag.toLowerCase();
    let cleaned = "";
    let last = 0;
    for (const match of attributes.matchAll(ATTRIBUTE_PATTERN)) {
      const index = match.index ?? 0;
      const [attribute, name, equals, doubleQuoted, singleQuoted] = match;
      const value = doubleQuoted ?? singleQuoted ?? "";
      cleaned += attributes.slice(last, index);
      if (!hasSentinel(value)) {
        cleaned += attribute;
      } else {
        const kept = keepAllowedValue(tag, name.toLowerCase(), value, markers);
        cleaned += kept === null ? `${name}${equals}""` : `${name}${equals}"${kept}"`;
      }
      last = index + attribute.length;
    }
    cleaned += attributes.slice(last);
    return `<${rawTag}${cleaned}>`;
  });
  return removeAllSentinels(marked)
    .replaceAll(markers.link, REGISTRATION_MANAGE_LINK_SENTINEL)
    .replaceAll(markers.api, REGISTRATION_MANAGE_API_SENTINEL);
}
