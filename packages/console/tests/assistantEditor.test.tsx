import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistantEditor } from "../src/assistantEditor.js";
import { emptyDraft, toDraft } from "../src/assistantForm.js";
import { RefreshProvider } from "../src/refresh.js";
import { assistant, models } from "./fixtures.js";

afterEach(cleanup);

function editor(props: Partial<Parameters<typeof AssistantEditor>[0]>) {
  return render(
    <RefreshProvider>
      <AssistantEditor
        assistant={undefined}
        draft={emptyDraft("fake-model")}
        models={models}
        errors={{}}
        saving={false}
        saveBlocked={false}
        onChange={() => undefined}
        onSave={() => undefined}
        {...props}
      />
    </RefreshProvider>,
  );
}

describe("the Assistant editor", () => {
  it("shows the Assistant's ID and copies it in one click, even while it saves", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const saved = assistant({ assistantID: "8f14e45f-ceea-467f-a8f0-2d5c1b3a9e10" });
    const onSave = vi.fn();
    const result = editor({ assistant: saved, draft: toDraft(saved.document), saving: true, onSave });
    const line = result.getByText("Assistant ID").closest("p");
    expect(line).toBeTruthy();
    const scope = within(line as HTMLElement);
    expect(scope.getByText(saved.assistantID)).toBeTruthy();
    fireEvent.click(scope.getByRole("button", { name: `Copy ${saved.assistantID}` }));
    expect(await scope.findByText("Copied")).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(saved.assistantID);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("offers Copy again for the next Assistant opened in the same editor", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } });
    const first = assistant({ assistantID: "a1" });
    const second = assistant({ assistantID: "b2" });
    const props = { draft: toDraft(first.document), models, errors: {}, saving: false, saveBlocked: false, onChange: () => undefined, onSave: () => undefined };
    const result = render(<RefreshProvider><AssistantEditor assistant={first} {...props} /></RefreshProvider>);
    fireEvent.click(result.getByRole("button", { name: "Copy a1" }));
    expect(await result.findByText("Copied")).toBeTruthy();
    result.rerender(<RefreshProvider><AssistantEditor assistant={second} {...props} /></RefreshProvider>);
    expect(result.getByRole("button", { name: "Copy b2" }).textContent).toBe("Copy");
  });

  it("shows no ID for a new Assistant", () => {
    const result = editor({});
    expect(result.getByRole("heading", { name: "New Assistant" })).toBeTruthy();
    expect(result.queryByText("Assistant ID")).toBeNull();
  });
});
