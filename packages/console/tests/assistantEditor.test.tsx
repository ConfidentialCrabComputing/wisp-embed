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

  it("keeps a draft's model that the catalogue no longer lists visible and selected, marked as not in the catalogue", () => {
    const result = editor({ draft: emptyDraft("gone-model") });
    const select = result.getByLabelText("Model") as HTMLSelectElement;
    expect(select.value).toBe("gone-model");
    expect(select.selectedOptions[0]?.textContent).toBe("gone-model (not in the catalogue)");
    result.rerender(<RefreshProvider><AssistantEditor assistant={undefined} draft={emptyDraft("fake-model")} models={models} errors={{}} saving={false} saveBlocked={false} onChange={() => undefined} onSave={() => undefined} /></RefreshProvider>);
    expect(result.queryByText("gone-model (not in the catalogue)")).toBeNull();
    result.rerender(<RefreshProvider><AssistantEditor assistant={undefined} draft={emptyDraft("fake-model")} models={[]} errors={{}} saving={false} saveBlocked={false} onChange={() => undefined} onSave={() => undefined} /></RefreshProvider>);
    expect((result.getByLabelText("Model") as HTMLSelectElement).selectedOptions[0]?.textContent).toBe("fake-model");
  });

  it("warns under a token cap at or below the selected model's output budget, and not for a larger, invalid or unknown one", () => {
    const warning = "Each Turn of this model holds more than its 4,096 output tokens. With this cap, the Assistant refuses every Turn.";
    const draft = { ...emptyDraft("fake-model"), tokensPerDay: "4096", tokensPerMonth: "1000000" };
    const result = editor({ draft });
    const day = result.getByText("Assistant tokens per day").closest("label");
    const month = result.getByText("Assistant tokens per month").closest("label");
    expect([day?.textContent?.includes(warning), month?.textContent?.includes(warning)]).toEqual([true, false]);
    expect(result.getAllByRole("status").map((status) => status.textContent)).toEqual([warning]);
    for (const tokensPerDay of ["4097", "", "abc", "0"]) {
      result.rerender(<RefreshProvider><AssistantEditor assistant={undefined} draft={{ ...draft, tokensPerDay }} models={models} errors={{}} saving={false} saveBlocked={false} onChange={() => undefined} onSave={() => undefined} /></RefreshProvider>);
      expect(result.queryByText(warning)).toBeNull();
    }
    result.rerender(<RefreshProvider><AssistantEditor assistant={undefined} draft={{ ...draft, model: "fake-other" }} models={models} errors={{}} saving={false} saveBlocked={false} onChange={() => undefined} onSave={() => undefined} /></RefreshProvider>);
    expect(result.queryByText(warning)).toBeNull();
    result.rerender(<RefreshProvider><AssistantEditor assistant={undefined} draft={{ ...draft, tokensPerMonth: "10" }} models={models} errors={{ tokensPerMonth: "Too low" }} saving={false} saveBlocked={false} onChange={() => undefined} onSave={() => undefined} /></RefreshProvider>);
    expect(result.getAllByText(warning)).toHaveLength(1);
    expect(result.getByText("Too low")).toBeTruthy();
  });

  it("shows no ID for a new Assistant", () => {
    const result = editor({});
    expect(result.getByRole("heading", { name: "New Assistant" })).toBeTruthy();
    expect(result.queryByText("Assistant ID")).toBeNull();
  });
});
