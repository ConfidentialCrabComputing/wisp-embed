import { describe, expect, it } from "vitest";
import { isolatedDocumentReader } from "../src/documentChild.js";
import { pdfOf } from "./helpers/documentFixtures.js";

describe("reading a document in its own child process", () => {
  it("answers the text read in the child", async () => {
    const read = await isolatedDocumentReader()("report.pdf", pdfOf(["Hello from the child"]), "application/pdf");
    expect(read).toMatchObject({ kind: "read", pageCount: 1 });
    expect(read.kind === "read" && read.document.segments[0]?.text).toBe("Hello from the child");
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
