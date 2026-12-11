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
const CSS_URL_PATTERN = /url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\)/gi;

function attributeIsAllowed(tag: string, name: string, value: string) {
  if (!hasSentinel(value)) return true;
  const decoded = value.trim();
  if (tag === "img" && name === "src") return PASS_IMAGE_PATTERN.test(decoded);
  if ((tag === "a" || tag === "area") && name === "href") {
    // The page link may only start the address: a token anywhere else would be sent to whatever host precedes it.
    return decoded.startsWith(REGISTRATION_MANAGE_LINK_SENTINEL)
      && !decoded.slice(REGISTRATION_MANAGE_LINK_SENTINEL.length).includes(REGISTRATION_MANAGE_API_SENTINEL);
  }
  return false;
}

/**
 * Run on a message body before delivery swaps its private-link placeholders for real addresses. A placeholder is kept
 * only where it is meant to go: the page link in an `href`, and the exact check-in pass picture address in an `img`
 * `src`. Anywhere else (another image address, a `background` attribute, a `srcset`, a CSS `url()`, a `style` block, a
 * link that does not start with the placeholder) it is removed, so a private address is never filled into a remote
 * resource address. Runs on the placeholders, so what it keeps is exactly what is later resolved.
 */
export function removeUnsafeLinkPlaceholders(html: string): string {
  if (!hasSentinel(html)) return html;
  const withTags = html.replace(TAG_PATTERN, (tagText, rawTag: string, attributes: string) => {
    if (!hasSentinel(attributes)) return tagText;
    const tag = rawTag.toLowerCase();
    let cleaned = "";
    let last = 0;
    for (const match of attributes.matchAll(ATTRIBUTE_PATTERN)) {
      const index = match.index ?? 0;
      const [attribute, name, equals, doubleQuoted, singleQuoted] = match;
      const value = doubleQuoted ?? singleQuoted ?? "";
      // Text between attributes (an unquoted value, stray characters) is never a place a placeholder may stay.
      cleaned += removeSentinels(attributes.slice(last, index));
      cleaned += attributeIsAllowed(tag, name.toLowerCase(), value) ? attribute : `${name}${equals}""`;
      last = index + attribute.length;
    }
    cleaned += removeSentinels(attributes.slice(last));
    return `<${rawTag}${cleaned}>`;
  });
  return withTags.replace(CSS_URL_PATTERN, (match) => (hasSentinel(match) ? "url()" : match));
}
