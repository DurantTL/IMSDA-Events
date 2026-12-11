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
});
