import type { ForkOptions } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isolatedDocumentReader } from "../src/documentChild.js";
import { pdfOf } from "./helpers/documentFixtures.js";

const forked = vi.hoisted(() => ({ options: [] as ForkOptions[] }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    fork: (modulePath: string, args: readonly string[], options: ForkOptions) => {
      forked.options.push(options);
      return actual.fork(modulePath, args, { ...options, uid: undefined, gid: undefined });
    },
  };
});

describe("reading a document in its own child process", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("answers the text read in the child", async () => {
    const read = await isolatedDocumentReader()("report.pdf", pdfOf(["Hello from the child"]), "application/pdf");
    expect(read).toMatchObject({ kind: "read", pageCount: 1 });
    expect(read.kind === "read" && read.document.segments[0]?.text).toBe("Hello from the child");
  }, 30_000);

  it("starts the child with an empty environment, as the service's user when it is not root", async () => {
    vi.spyOn(process, "getuid").mockReturnValue(1000);
    forked.options.splice(0);
    const read = await isolatedDocumentReader()("notes.pdf", pdfOf(["No secrets here"]), "application/pdf");
    expect(read).toMatchObject({ kind: "read" });
    expect(forked.options).toMatchObject([{ env: {} }]);
    expect(forked.options[0]).not.toHaveProperty("uid");
  }, 30_000);

  it("runs the child as nobody when the service runs as root", async () => {
    vi.spyOn(process, "getuid").mockReturnValue(0);
    forked.options.splice(0);
    const read = await isolatedDocumentReader()("notes.pdf", pdfOf(["Read as nobody"]), "application/pdf");
    expect(read).toMatchObject({ kind: "read" });
    expect(forked.options).toMatchObject([{ env: {}, uid: 65534, gid: 65534 }]);
  }, 30_000);

  it("kills the child at the deadline and answers unreadable", async () => {
    const read = await isolatedDocumentReader(1)("report.pdf", pdfOf(["late"]), "application/pdf");
    expect(read).toEqual({ kind: "unreadable", mediaType: "application/pdf" });
  });

  it.runIf(process.platform === "linux")("kills a child whose resident memory passes the cap and answers unreadable", async () => {
    const read = await isolatedDocumentReader(30_000, 1)("report.pdf", pdfOf(["heavy"]), "application/pdf");
    expect(read).toEqual({ kind: "unreadable", mediaType: "application/pdf" });
  }, 30_000);
});
