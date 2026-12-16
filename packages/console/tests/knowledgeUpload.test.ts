import { describe, expect, it } from "vitest";
import {
  fileTooLarge,
  knowledgeBaseFull,
  maxFileBytes,
  notUTF8,
  prepareUpload,
  sizeLabel,
  unreadableFile,
  unsupportedFormat,
  uploadedMessage,
  uploadRefusal,
} from "../src/knowledgeUpload.js";

describe("preparing a Knowledge Base upload", () => {
  it("maps each accepted extension or media type to the service's media type", async () => {
    const cases: [string, string, string][] = [
      ["notes.txt", "", "text/plain"],
      ["README.MD", "", "text/markdown"],
      ["guide.markdown", "", "text/markdown"],
      ["page.html", "", "text/html"],
      ["page.htm", "", "text/html"],
      ["export", "text/html", "text/html"],
    ];
    for (const [name, type, mediaType] of cases) {
      expect(
        await prepareUpload(new File(["Hello é"], name, { type })),
      ).toEqual({
        kind: "ready",
        upload: { name, mediaType, content: "Hello é" },
      });
    }
  });

  it("refuses other formats and files over 5 MB of UTF-8 before reading the service", async () => {
    expect(
      await prepareUpload(
        new File(["%PDF"], "file.pdf", { type: "application/pdf" }),
      ),
    ).toEqual({ kind: "refused", message: unsupportedFormat });
    expect(
      await prepareUpload(new File(["x".repeat(maxFileBytes + 1)], "big.txt")),
    ).toEqual({ kind: "refused", message: fileTooLarge });
    const invalid = new Uint8Array([0x48, 0x69, 0xff, 0xfe]);
    expect(await prepareUpload(new File([invalid], "bytes.txt"))).toEqual({
      kind: "refused",
      message: notUTF8,
    });
    const unreadable = new File(["text"], "locked.txt");
    Object.defineProperty(unreadable, "arrayBuffer", {
      value: () => Promise.reject(new DOMException("Locked", "NotReadableError")),
    });
    expect(await prepareUpload(unreadable)).toEqual({
      kind: "refused",
      message: unreadableFile,
    });
    expect(
      await prepareUpload(new File(["x".repeat(maxFileBytes)], "edge.txt")),
    ).toMatchObject({ kind: "ready" });
  });

  it("explains the service's refusals", () => {
    expect(
      uploadRefusal({
        kind: "refused",
        status: 415,
        error: "unsupportedFormat",
      }),
    ).toBe(unsupportedFormat);
    expect(
      uploadRefusal({ kind: "refused", status: 413, error: "fileTooLarge" }),
    ).toBe(fileTooLarge);
    expect(
      uploadRefusal({
        kind: "refused",
        status: 409,
        error: "knowledgeBaseFull",
      }),
    ).toBe(knowledgeBaseFull);
    expect(
      uploadRefusal({
        kind: "invalid",
        issues: [
          { path: "content", message: "Control characters are not allowed" },
        ],
      }),
    ).toBe("The service refused the file. Control characters are not allowed");
    expect(
      uploadRefusal({
        kind: "refused",
        status: 404,
        error: "assistantNotFound",
      }),
    ).toBe("This Assistant no longer exists in this Organization.");
  });

  it("writes sizes in bytes, KB and MB", () => {
    expect(sizeLabel(512)).toBe("512 bytes");
    expect(sizeLabel(2048)).toBe("2.0 KB");
    expect(sizeLabel(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("words the upload message after the stored file's state", () => {
    const file = { fileID: "f1", name: "a.md", mediaType: "text/markdown", bytes: 1, passageCount: 0, createdAt: "", updatedAt: "" };
    expect(uploadedMessage({ ...file, state: "indexing" })).toBe("Uploaded a.md. The service is indexing it.");
    expect(uploadedMessage({ ...file, state: "indexed", passageCount: 3 })).toBe("Uploaded a.md. The service has indexed it.");
    expect(uploadedMessage({ ...file, state: "indexed" })).toBe("Uploaded a.md, but the service found no usable text in it. The Assistant cannot use it.");
    expect(uploadedMessage({ ...file, state: "failed" })).toBe("Uploaded a.md, but its indexing failed. Delete it, then upload a corrected file.");
  });
});
