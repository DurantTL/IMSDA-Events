import { describe, expect, it } from "vitest";
import { removeUnsafeLinkPlaceholders } from "@/modules/communications/email-token-safety";
import {
  REGISTRATION_MANAGE_API_SENTINEL as API,
  REGISTRATION_MANAGE_LINK_SENTINEL as LINK,
} from "@/modules/communications/manage-link";

describe("private link placeholders in message HTML", () => {
  it("keeps the page link in a link address", () => {
    const html = `<a href="${LINK}" style="color:#000">Open</a>`;
    expect(removeUnsafeLinkPlaceholders(html)).toBe(html);
  });

  it("keeps the check-in pass picture address", () => {
    const html = `<img src="${API}/attendee-passes/abc123/qr?format=png" alt="Pass" />`;
    expect(removeUnsafeLinkPlaceholders(html)).toBe(html);
  });

  it("does not fill a placeholder into another image address", () => {
    for (const html of [
      `<img src="${LINK}" alt="x" />`,
      `<img src="${API}/other" alt="x" />`,
      `<img src="https://images.example.test/a.png?t=${LINK}" alt="x" />`,
      `<img alt="a>b" src='${LINK}' />`,
      `<img srcset="${LINK} 1x" alt="x" />`,
      `<td background="${LINK}">x</td>`,
      `<div style="background:url(${LINK})">x</div>`,
      `<style>.a{background-image:url('${API}/x')}</style>`,
    ]) {
      const cleaned = removeUnsafeLinkPlaceholders(html);
      expect(cleaned).not.toContain(LINK);
      expect(cleaned).not.toContain(API);
    }
  });

  it("does not let a link carry the placeholder after another host", () => {
    const cleaned = removeUnsafeLinkPlaceholders(`<a href="https://other.example.test/?t=${LINK}">x</a>`);
    expect(cleaned).not.toContain(LINK);
    expect(removeUnsafeLinkPlaceholders(`<a href="${API}/x">x</a>`)).not.toContain(API);
  });

  it("leaves visible text and unrelated markup alone", () => {
    const html = `<p>Hello</p><img src="https://images.example.test/a.png" alt="x" />`;
    expect(removeUnsafeLinkPlaceholders(html)).toBe(html);
  });

  it("removes placeholders even when the markup is malformed or hidden in styles", () => {
    for (const html of [
      `<img src="https://x.test/?t=${API}" alt=x'>`,
      `<img a"b="c" src="https://x.test/?t=${API}">`,
      `<img x${API}="y">`,
      `<style>@import "https://x.test/?t=${API}";</style>`,
      `<style>.a{background:image-set("${API}/x" 1x)}</style>`,
      `<style>.a{background:\\75rl(${API}/x)}</style>`,
      `<p>${LINK} and ${API}</p>`,
      `<a href="${LINK}" title='x>${API}`,
    ]) {
      const cleaned = removeUnsafeLinkPlaceholders(html);
      expect(cleaned).not.toContain(LINK);
      expect(cleaned).not.toContain(API);
    }
  });

  it("does not let leftovers join into a new placeholder", () => {
    const split = `__IMSDA_PRIVATE_${LINK}MANAGE_API__`;
    expect(removeUnsafeLinkPlaceholders(`<p>${split}</p>`)).not.toContain("__IMSDA_PRIVATE_MANAGE");
  });

  it("keeps the allowed places while cleaning a different malformed tag", () => {
    const good = `<a href="${LINK}">Open</a><img src="${API}/attendee-passes/abc/qr?format=png" alt="Pass" />`;
    const cleaned = removeUnsafeLinkPlaceholders(`${good}<img src="x?t=${API}" alt=x'>`);
    expect(cleaned.startsWith(good)).toBe(true);
    expect(cleaned.slice(good.length)).not.toContain(API);
  });
});
