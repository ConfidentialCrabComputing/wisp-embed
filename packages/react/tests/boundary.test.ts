import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sdk = join(process.cwd(), "..", "sdk");

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((item) => {
    const path = join(directory, item.name);
    if (item.isDirectory()) {
      return sources(path);
    }
    return [path];
  });
}

describe("the core SDK", () => {
  it("depends on React in no dependency field and imports it nowhere", () => {
    const manifest = JSON.parse(readFileSync(join(sdk, "package.json"), "utf8")) as Record<string, unknown>;
    const fields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].map((field) => Object.keys((manifest[field] ?? {}) as Record<string, string>));
    expect(fields.flat().filter((name) => /react/.test(name))).toEqual([]);
    const importing = sources(join(sdk, "src")).filter((path) => /from ["'](react|react-dom)(\/[^"']*)?["']/.test(readFileSync(path, "utf8")));
    expect(importing).toEqual([]);
  });
});
