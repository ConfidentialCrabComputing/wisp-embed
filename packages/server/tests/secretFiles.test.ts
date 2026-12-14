import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateEnrollmentKeyPair } from "../src/enrollment.js";
import { discardFile, fillFile, moveFile, reserveFile, writePrivateKey } from "../src/secretFiles.js";

function folder(): string {
  return mkdtempSync(join(tmpdir(), "embed-secret-"));
}

describe("the secret files", () => {
  it("reserve a new 0600 file and write all of its content", () => {
    const path = join(folder(), "api-key");
    const descriptor = reserveFile(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    fillFile(descriptor, path, "x".repeat(70_000));
    expect(readFileSync(path, "utf8")).toBe("x".repeat(70_000));
  });

  it("refuse a file that exists", () => {
    const path = join(folder(), "api-key");
    writeFileSync(path, "kept");
    expect(() => reserveFile(path)).toThrow(`${path} already exists`);
    expect(readFileSync(path, "utf8")).toBe("kept");
  });

  it("remove a partial file when the write fails", () => {
    const path = join(folder(), "api-key");
    closeSync(reserveFile(path));
    const readOnly = openSync(path, "r");
    expect(() => fillFile(readOnly, path, "secret")).toThrow();
    expect(existsSync(path)).toBe(false);
  });

  it("discard a reserved file", () => {
    const path = join(folder(), "api-key");
    discardFile(reserveFile(path), path);
    expect(existsSync(path)).toBe(false);
  });

  it("keep a private key only when it gives the expected public key", () => {
    const pair = generateEnrollmentKeyPair();
    const kept = join(folder(), "recovery-key.pem");
    writePrivateKey(kept, pair.privateKey, pair.publicKey);
    expect(readFileSync(kept, "utf8")).toBe(pair.privateKey);
    const wrong = join(folder(), "recovery-key.pem");
    expect(() => writePrivateKey(wrong, pair.privateKey, generateEnrollmentKeyPair().publicKey)).toThrow("does not hold the expected private key");
    expect(existsSync(wrong)).toBe(false);
  });

  it("remove the file when the written key cannot be read back as a private key", () => {
    const path = join(folder(), "recovery-key.pem");
    expect(() => writePrivateKey(path, "not a key", generateEnrollmentKeyPair().publicKey)).toThrow();
    expect(existsSync(path)).toBe(false);
  });

  it("move a file in place", () => {
    const directory = folder();
    writeFileSync(join(directory, "next"), "new");
    moveFile(join(directory, "next"), join(directory, "current"));
    expect(readFileSync(join(directory, "current"), "utf8")).toBe("new");
    expect(existsSync(join(directory, "next"))).toBe(false);
  });
});
