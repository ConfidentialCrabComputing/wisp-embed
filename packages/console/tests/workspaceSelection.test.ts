import { describe, expect, it } from "vitest";
import { toDraft } from "../src/assistantForm.js";
import { withPublicAccessOf } from "../src/workspaceSelection.js";
import type { Selection } from "../src/workspaceSelection.js";
import { assistant, document } from "./fixtures.js";

const opened = assistant({ document: { ...document, access: "noBackend", publicAccess: true } });

function edited(): Selection {
  return { assistant: opened, draft: { ...toDraft(opened.document), name: "" }, pristine: toDraft(opened.document), errors: { name: "Enter a name." } };
}

describe("a draft kept over a public access change", () => {
  it("takes the returned version as its base when public access is the one difference", () => {
    const newer = assistant({ updatedAt: "2026-01-03T00:00:00.000Z", document: { ...opened.document, publicAccess: false } });
    const kept = withPublicAccessOf(edited(), newer);
    expect(kept).toEqual({ ...edited(), assistant: newer });
  });

  it("keeps its base after a change of another Member, so a save meets that change", () => {
    const newer = assistant({ updatedAt: "2026-01-03T00:00:00.000Z", document: { ...opened.document, name: "Renamed", publicAccess: false } });
    const kept = withPublicAccessOf(edited(), newer);
    expect(kept.assistant).toEqual({ ...opened, document: { ...opened.document, publicAccess: false } });
    expect([kept.draft, kept.errors]).toEqual([edited().draft, edited().errors]);
  });

  it("leaves another Assistant's draft alone", () => {
    const other = assistant({ assistantID: "a2", document: { ...opened.document, publicAccess: false } });
    expect(withPublicAccessOf(edited(), other)).toEqual(edited());
  });
});
