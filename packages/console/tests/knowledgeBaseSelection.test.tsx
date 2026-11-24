import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assistant, deferred, document, json } from "./fixtures.js";
import {
  renderAt,
  service,
  stored,
  useWorkspaceTimers,
} from "./workspaceHarness.js";

useWorkspaceTimers();

afterEach(() => {
  vi.restoreAllMocks();
});

function highlighted(name: string): string | null | undefined {
  const list = screen.getByRole("list", { name: "Assistants" });
  return within(list)
    .getByText(name)
    .closest("button")
    ?.getAttribute("aria-current");
}

async function editSupport(): Promise<void> {
  const list = await screen.findByRole("list", { name: "Assistants" });
  fireEvent.click(await within(list).findByText("Support"));
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: "Unsaved name" },
  });
}

describe("the selection behind a Knowledge Base path", () => {
  it("highlights the shown Assistant and keeps an unsaved draft of another one on back or forward", async () => {
    const { go } = renderAt(service({}), { view: "assistants" });
    await editSupport();
    go({ view: "knowledgeBase", assistantID: "a2" });
    expect(
      await screen.findByRole("heading", { name: "Knowledge Base of Sales" }),
    ).toBeTruthy();
    expect(highlighted("Sales")).toBe("true");
    expect(highlighted("Support")).toBe("false");
    go({ view: "assistants" });
    expect(screen.getByDisplayValue("Unsaved name")).toBeTruthy();
  });

  it("asks before Edit Assistant discards another Assistant's unsaved changes", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { go, navigate } = renderAt(service({}), { view: "assistants" });
    await editSupport();
    go({ view: "knowledgeBase", assistantID: "a2" });
    await screen.findByRole("heading", { name: "Knowledge Base of Sales" });
    navigate.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Edit Assistant" }));
    expect(confirm).toHaveBeenCalledWith(
      "Discard the unsaved changes to Support?",
    );
    expect(navigate).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Edit Assistant" }));
    expect(navigate).toHaveBeenLastCalledWith({ view: "assistants" });
    go({ view: "assistants" });
    expect(screen.getByRole("heading", { name: "Edit Sales" })).toBeTruthy();
    expect(screen.queryByDisplayValue("Unsaved name")).toBeNull();
  });

  it("opens the shown Assistant without a question when nothing is unsaved", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const { go, navigate } = renderAt(service({}), {
      view: "knowledgeBase",
      assistantID: "a2",
    });
    await waitFor(() => expect(highlighted("Sales")).toBe("true"));
    fireEvent.click(screen.getByRole("button", { name: "Edit Assistant" }));
    expect(confirm).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenLastCalledWith({ view: "assistants" });
    go({ view: "assistants" });
    expect(screen.getByRole("heading", { name: "Edit Sales" })).toBeTruthy();
  });

  it("does not reselect while a save runs, and reselects once it ends", async () => {
    const saved = deferred<Response>();
    const { go } = renderAt(
      service({}, (request) => {
        if (request.method === "PUT") {
          return saved.promise;
        }
        return undefined;
      }),
      { view: "assistants" },
    );
    const list = await screen.findByRole("list", { name: "Assistants" });
    fireEvent.click(await within(list).findByText("Support"));
    await waitFor(() =>
      expect(screen.getByRole("option", { name: /^Fake Model/ })).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save Assistant" }));
    go({ view: "knowledgeBase", assistantID: "a2" });
    await screen.findByRole("heading", { name: "Knowledge Base of Sales" });
    go({ view: "assistants" });
    expect(screen.getByRole("heading", { name: "Edit Support" })).toBeTruthy();
    go({ view: "knowledgeBase", assistantID: "a2" });
    saved.resolve(json(200, stored[0]));
    await new Promise((resolve) => setTimeout(resolve, 50));
    go({ view: "assistants" });
    expect(
      await screen.findByRole("heading", { name: "Edit Sales" }),
    ).toBeTruthy();
  });

  it("asks before the list or New Assistant replaces unsaved changes, and keeps them on a click of the same Assistant", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderAt(service({}), { view: "assistants" });
    await editSupport();
    const list = screen.getByRole("list", { name: "Assistants" });
    fireEvent.click(within(list).getByText("Support"));
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("Unsaved name")).toBeTruthy();
    fireEvent.click(within(list).getByText("Sales"));
    expect(confirm).toHaveBeenLastCalledWith("Discard the unsaved changes to Support?");
    expect(screen.getByDisplayValue("Unsaved name")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New Assistant" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(screen.getByDisplayValue("Unsaved name")).toBeTruthy();
    confirm.mockReturnValue(true);
    fireEvent.click(within(list).getByText("Sales"));
    expect(screen.getByRole("heading", { name: "Edit Sales" })).toBeTruthy();
  });

  it("reads the shown Assistant for Edit Assistant when the list does not hold it, and stays on a refusal", async () => {
    const extra = assistant({ assistantID: "a3", document: { ...document, name: "Hidden" } });
    let found = false;
    const { go, navigate } = renderAt(
      service({}, (request) => {
        if (request.path === "/v1/assistants/a3") {
          return (found && json(200, extra)) || json(404, { error: "assistantNotFound" });
        }
        return undefined;
      }),
      { view: "knowledgeBase", assistantID: "a3" },
    );
    await screen.findByRole("heading", { name: "Knowledge Base of this Assistant" });
    await screen.findByText("Support");
    navigate.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Edit Assistant" }));
    expect(await screen.findByText("This Assistant no longer exists in this Organization.")).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    found = true;
    fireEvent.click(screen.getByRole("button", { name: "Edit Assistant" }));
    await waitFor(() => expect(navigate).toHaveBeenLastCalledWith({ view: "assistants" }));
    go({ view: "assistants" });
    expect(screen.getByRole("heading", { name: "Edit Hidden" })).toBeTruthy();
  });

  it("drops a late Edit Assistant read when the route or the selection changed meanwhile", async () => {
    const extra = assistant({ assistantID: "a3", document: { ...document, name: "Hidden" } });
    const reads = [deferred<Response>(), deferred<Response>()];
    const pending = [...reads];
    const { go, navigate } = renderAt(
      service({}, (request) => (request.path === "/v1/assistants/a3" && pending.shift()?.promise) || undefined),
      { view: "knowledgeBase", assistantID: "a3" },
    );
    const list = await screen.findByRole("list", { name: "Assistants" });
    await within(list).findByText("Support");
    navigate.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Edit Assistant" }));
    go({ view: "knowledgeBase", assistantID: "a2" });
    reads[0]?.resolve(json(200, extra));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(navigate).not.toHaveBeenCalled();
    go({ view: "knowledgeBase", assistantID: "a3" });
    await screen.findByRole("heading", { name: "Knowledge Base of this Assistant" });
    fireEvent.click(screen.getByRole("button", { name: "Edit Assistant" }));
    fireEvent.click(within(list).getByText("Support"));
    navigate.mockClear();
    reads[1]?.resolve(json(200, extra));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(navigate).not.toHaveBeenCalled();
    go({ view: "assistants" });
    expect(screen.getByRole("heading", { name: "Edit Support" })).toBeTruthy();
  });

  it("asks only after the models load, and drops New Assistant when the selection changed meanwhile", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const catalogue = deferred<Response>();
    let modelReads = 0;
    renderAt(
      service({}, (request) => {
        if (request.path !== "/v1/models") {
          return undefined;
        }
        modelReads += 1;
        return (modelReads === 1 && json(500, {})) || catalogue.promise;
      }),
      { view: "assistants" },
    );
    await screen.findByText("Support");
    await waitFor(() => expect(modelReads).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "New Assistant" }));
    await editSupport();
    catalogue.resolve(json(200, { models: [{ modelID: "fake-model", label: "Fake Model", default: true, price: { usdPerMillionInputTokens: 1, usdPerMillionCachedInputTokens: 1, usdPerMillionOutputTokens: 1 }, regions: [] }] }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("Unsaved name")).toBeTruthy();
  });

  it("drops New Assistant when the Member leaves for another screen before the models load", async () => {
    const catalogue = deferred<Response>();
    let modelReads = 0;
    const { go, navigate } = renderAt(
      service({}, (request) => {
        if (request.path !== "/v1/models") {
          return undefined;
        }
        modelReads += 1;
        return (modelReads === 1 && json(500, {})) || catalogue.promise;
      }),
      { view: "assistants" },
    );
    await screen.findByText("Support");
    await waitFor(() => expect(modelReads).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "New Assistant" }));
    go({ view: "members" });
    navigate.mockClear();
    catalogue.resolve(json(200, { models: [{ modelID: "fake-model", label: "Fake Model", default: true, price: { usdPerMillionInputTokens: 1, usdPerMillionCachedInputTokens: 1, usdPerMillionOutputTokens: 1 }, regions: [] }] }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(navigate).not.toHaveBeenCalled();
    go({ view: "assistants" });
    expect(screen.getByRole("heading", { name: "Select an Assistant" })).toBeTruthy();
  });
});
