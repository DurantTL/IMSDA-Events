import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { patchRuntimeSource, runtimeFile } from "../scripts/postinstall/patch-prisma-runtime.mjs";

const read = (path: string) => readFileSync(path, "utf8");

describe("Prisma runtime speed patch", () => {
  it("still finds the code it patches in the installed Prisma client", () => {
    // Holds whether or not this install ran postinstall. A failure means Prisma was upgraded: see the script.
    expect(patchRuntimeSource(read(runtimeFile())).ok).toBe(true);
  });

  it("builds the same name-to-field map, and patching twice changes nothing", () => {
    const original = "let a=m.fields.reduce((l,u)=>({...l,[u.name]:u}),{});return a";
    const first = patchRuntimeSource(original);
    expect(first).toMatchObject({ changed: true, ok: true });
    expect(patchRuntimeSource(first.source)).toMatchObject({ changed: false, ok: true });
    const model = { fields: [{ name: "id" }, { name: "event", kind: "object" }] };
    expect(new Function("m", first.source)(model)).toEqual(new Function("m", original)(model));
  });

  it("runs on every install, including the Docker image's", () => {
    expect(JSON.parse(read("package.json")).scripts.postinstall).toContain("node scripts/postinstall/patch-prisma-runtime.mjs");
    const dockerfile = read("Dockerfile");
    const copied = dockerfile.indexOf("COPY scripts/postinstall ./scripts/postinstall");
    expect(copied).toBeGreaterThan(-1);
    expect(copied).toBeLessThan(dockerfile.indexOf("RUN npm ci"));
  });
});
