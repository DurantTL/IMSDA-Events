// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicRegistrationFiles } from "@/components/public-registration-files";
import { RegistrationFilesPanel } from "@/components/registration-files-panel";

/** Two people's files often share a name, so every control says whose file it acts on (#2361). */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const people = ["Avery Sample", "Jordan Sample"];
let host: HTMLDivElement;

async function show(element: ReturnType<typeof createElement>) {
  host = document.body.appendChild(document.createElement("div"));
  await act(async () => createRoot(host).render(element));
}
const labels = () => [...host.querySelectorAll("button[aria-label]")].map((button) => button.getAttribute("aria-label"));

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("file controls name the question and the person (#2361)", () => {
  it("on the private page, in the label and in the confirmation", async () => {
    const fields = people.map((personName, index) => ({
      entryKey: `f-${index}`, fieldKey: "f", attendeeId: `att_${index}`, personName, label: "Release", helpText: "", canAdd: true,
      allowedTypes: ["application/pdf" as const], maxBytes: 1024, maxFiles: 3, files: [{ id: `u${index}`, fileName: "scan.pdf", byteSize: 100 }],
    }));
    await show(createElement(PublicRegistrationFiles, { token: "t", initialFields: fields }));
    expect(labels()).toEqual(["Remove scan.pdf, Release for Avery Sample", "Remove scan.pdf, Release for Jordan Sample"]);
    await act(async () => (host.querySelectorAll("button[aria-label]")[1] as HTMLButtonElement).click());
    expect(document.body.textContent).toContain("scan.pdf (Release for Jordan Sample) will be deleted");
  });

  it("on the staff registration", async () => {
    const files = people.map((personName, index) => ({ id: `u${index}`, fieldLabel: "Release", personName, fileName: "scan.pdf", byteSize: 100, retentionYear: 2027, held: index === 1 }));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ files, canHold: true })));
    await show(createElement(RegistrationFilesPanel, { eventId: "e", registrationId: "r" }));
    expect(labels()).toEqual([
      "Download scan.pdf, Release for Avery Sample",
      "Place a hold on scan.pdf, Release for Avery Sample",
      "Download scan.pdf, Release for Jordan Sample",
      "Release the hold on scan.pdf, Release for Jordan Sample",
    ]);
    await act(async () => (host.querySelectorAll("button[aria-label]")[3] as HTMLButtonElement).click());
    expect(document.body.textContent).toContain("scan.pdf, Release for Jordan Sample: this file can then be removed");
  });
});
