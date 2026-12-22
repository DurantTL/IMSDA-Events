import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { SERVICES, askSignIn, checkService, describeShape, serviceUrl } from "../scripts/eadventist-check.mjs";

const credentials = { email: "sample@example.org", password: "Sample:password-1", mask: "ANZZ" };
const answer = (body: string, status = 200) => vi.fn(async () => new Response(body, { status }));
const officers = JSON.stringify({
  officer_list: [
    { first_name: "Sample", email: "person@example.org", mobile: "(515) 555-0100" },
    { first_name: "Other", email: "", mobile: null },
  ],
});

describe("eAdventist connection check (#246)", () => {
  it("reports field names and filled counts, never values", async () => {
    const fetchImpl = answer(officers);
    const result = await checkService(SERVICES[1], credentials, fetchImpl);
    const output = result.lines.join("\n");
    expect(result.ok).toBe(true);
    expect(output).toContain("officer_list[].email  (string, filled 1 of 2)");
    expect(output).toContain("officer_list[].mobile  (null/string, filled 1 of 2)");
    for (const secret of ["Sample", "person@example.org", "555-0100", credentials.password, credentials.email]) {
      expect(output).not.toContain(secret);
    }
  });

  it("signs in to eAdventist only and does not follow redirects", async () => {
    const fetchImpl = answer("[]");
    await checkService(SERVICES[0], credentials, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://www.eadventist.net/web_services/organizations.json?mask=ANZZ",
      expect.objectContaining({ redirect: "manual", headers: expect.objectContaining({ Authorization: "Bearer sample@example.org:Sample:password-1" }) }),
    );
    expect(serviceUrl(SERVICES[1].path, "")).toBe("https://www.eadventist.net/web_services/v2/connect_officers");
  });

  it("never prints the body of a refused or unreadable answer", async () => {
    for (const fetchImpl of [answer("person@example.org", 401), answer("person@example.org")]) {
      const result = await checkService(SERVICES[0], credentials, fetchImpl);
      expect(result.ok).toBe(false);
      expect(result.lines.join("\n")).not.toContain("person@example.org");
    }
    const failed = await checkService(SERVICES[0], credentials, vi.fn(async () => { throw new TypeError(credentials.password); }));
    expect(failed.lines.join("\n")).not.toContain(credentials.password);
  });

  it("hides keys that could be data", () => {
    expect(describeShape({ "person@example.org": 1 })[0].path).toBe("(hidden key)");
    const byName = Object.fromEntries(Array.from({ length: 90 }, (_, index) => [`Name${index}`, 1]));
    expect(describeShape(byName).map((field: { path: string }) => field.path)).toEqual(["(hidden key)"]);
  });

  it("hides a small set of records keyed by name", () => {
    const paths = describeShape({ smith: { email: "a@example.org" }, jdoe: { email: "b@example.org" } })
      .map((field: { path: string }) => field.path);
    expect(paths).toEqual(["(hidden key)", "(hidden key).email"]);
  });

  it("stops after a refused sign-in", async () => {
    expect((await checkService(SERVICES[0], credentials, answer("", 401))).stop).toBe(true);
    expect((await checkService(SERVICES[0], credentials, answer("", 403))).stop).toBe(false);
  });

  it("never echoes the password, even when both lines arrive together", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let shown = "";
    output.on("data", (chunk) => { shown += String(chunk); });
    const signIn = askSignIn(input, output);
    input.write("sample@example.org\rSample:password-1\r");
    await expect(signIn).resolves.toEqual({ email: "sample@example.org", password: "Sample:password-1" });
    expect(shown).toContain("sample@example.org");
    expect(shown).not.toContain("password-1");
  });

  it("hides names that key records with optional fields or lists, and keeps capitalized fields", () => {
    const paths = (body: unknown) => describeShape(body).map((field: { path: string }) => field.path).join(" ");
    const optional = paths({ smith: { email: "a" }, jdoe: { email: "b", mobile: "c" } });
    const lists = paths({ smith: [{ office: "a" }], jdoe: [{ office: "b" }] });
    for (const output of [optional, lists]) {
      expect(output).not.toContain("smith");
      expect(output).not.toContain("jdoe");
    }
    expect(paths([{ OrgCode: "a", OrgName: "b" }])).toBe("[] [].OrgCode [].OrgName");
    expect(paths({ organizations: [{ org_code: "a" }], officers: [{ office: "b" }] })).toContain("officers[].office");
  });
});
