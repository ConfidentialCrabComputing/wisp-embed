import type { ForkOptions } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isolatedDocumentReader } from "../src/documentChild.js";
import { pdfOf } from "./helpers/documentFixtures.js";

const forked = vi.hoisted(() => ({ options: [] as ForkOptions[], answers: [] as unknown[] }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { EventEmitter } = await import("node:events");
  return {
    ...actual,
    fork: (modulePath: string, args: readonly string[], options: ForkOptions) => {
      forked.options.push(options);
      if (forked.answers.length === 0) {
        return actual.fork(modulePath, args, { ...options, uid: undefined, gid: undefined, execPath: undefined, execArgv: options.execArgv?.slice(options.execArgv.indexOf("--") + 2) });
      }
      const answer = forked.answers.shift();
      const child = Object.assign(new EventEmitter(), {
        pid: undefined,
        kill: () => true,
        send: (_job: unknown, sent: (error: Error | null) => void) => {
          sent(null);
          setImmediate(() => {
            child.emit("message", answer);
            child.emit("exit", 0);
          });
          return true;
        },
      });
      return child;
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

  it("runs the child under a user ID of its own through prlimit when the service runs as root", async () => {
    vi.spyOn(process, "getuid").mockReturnValue(0);
    forked.options.splice(0);
    const read = await isolatedDocumentReader()("notes.pdf", pdfOf(["Read as nobody"]), "application/pdf");
    expect(read).toMatchObject({ kind: "read" });
    expect(forked.options).toMatchObject([{ env: {}, uid: 100_000, gid: 100_000, execPath: "/usr/bin/prlimit", execArgv: ["--nproc=64", "--", process.execPath, "--max-old-space-size=512", "--import", "tsx"] }]);
  }, 30_000);

  it("checks the child's answer, keeps the media type the service found and drops what the child adds", async () => {
    forked.answers.push(
      { kind: "read", mediaType: "text/plain", document: { segments: [{ text: "Hello", forged: true }], cut: false }, pageCount: 1 },
      { kind: "read", mediaType: "application/pdf", document: "not a document" },
    );
    const reader = isolatedDocumentReader();
    expect(await reader("report.pdf", pdfOf(["x"]), "application/pdf")).toEqual({
      kind: "read",
      mediaType: "application/pdf",
      document: { segments: [{ text: "Hello" }], cut: false },
      pageCount: 1,
    });
    expect(await reader("report.pdf", pdfOf(["x"]), "application/pdf")).toEqual({ kind: "unreadable", mediaType: "application/pdf" });
  });

  it("kills the child at the deadline and answers unreadable", async () => {
    const read = await isolatedDocumentReader(1)("report.pdf", pdfOf(["late"]), "application/pdf");
    expect(read).toEqual({ kind: "unreadable", mediaType: "application/pdf" });
  });

  it.runIf(process.platform === "linux")("kills a child whose resident memory passes the cap and answers unreadable", async () => {
    const read = await isolatedDocumentReader(30_000, 1)("report.pdf", pdfOf(["heavy"]), "application/pdf");
    expect(read).toEqual({ kind: "unreadable", mediaType: "application/pdf" });
  }, 30_000);
});
