import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferred, json } from "./fixtures.js";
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
  fireEvent.change(screen.getAllByLabelText("Name")[0] as HTMLInputElement, {
    target: { value: "Unsaved name" },
  });
}

describe("the selection behind a Knowledge Base path", () => {
  it("keeps an unsaved draft of another Assistant on back or forward to a Knowledge Base path", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const { go } = renderAt(service({}), { view: "assistants" });
    await editSupport();
    go({ view: "knowledgeBase", assistantID: "a2" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole("heading", { name: "Edit Support" })).toBeTruthy();
    expect(screen.getByDisplayValue("Unsaved name")).toBeTruthy();
    expect(highlighted("Support")).toBe("true");
    expect(highlighted("Sales")).toBe("false");
    expect(confirm).not.toHaveBeenCalled();
    go({ view: "assistants" });
    expect(screen.getByDisplayValue("Unsaved name")).toBeTruthy();
  });

  it("opens the shown Assistant without a question when nothing is unsaved", async () => {
    const confirm = vi.spyOn(window, "confirm");
    renderAt(service({}), {
      view: "knowledgeBase",
      assistantID: "a2",
    });
    await waitFor(() => expect(highlighted("Sales")).toBe("true"));
    expect(screen.getByRole("heading", { name: "Edit Sales" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Knowledge Base" })).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();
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
    expect(screen.getByRole("heading", { name: "Edit Support" })).toBeTruthy();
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
    expect(confirm).toHaveBeenLastCalledWith(
      "Discard the unsaved changes to Support?",
    );
    expect(screen.getByDisplayValue("Unsaved name")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New Assistant" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(screen.getByDisplayValue("Unsaved name")).toBeTruthy();
    confirm.mockReturnValue(true);
    fireEvent.click(within(list).getByText("Sales"));
    expect(screen.getByRole("heading", { name: "Edit Sales" })).toBeTruthy();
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
    catalogue.resolve(
      json(200, {
        models: [
          {
            modelID: "fake-model",
            label: "Fake Model",
            default: true,
            price: {
              usdPerMillionInputTokens: 1,
              usdPerMillionCachedInputTokens: 1,
              usdPerMillionOutputTokens: 1,
            },
            regions: [],
          },
        ],
      }),
    );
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
    go({ view: "enrollmentKey" });
    navigate.mockClear();
    catalogue.resolve(
      json(200, {
        models: [
          {
            modelID: "fake-model",
            label: "Fake Model",
            default: true,
            price: {
              usdPerMillionInputTokens: 1,
              usdPerMillionCachedInputTokens: 1,
              usdPerMillionOutputTokens: 1,
            },
            regions: [],
          },
        ],
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(navigate).not.toHaveBeenCalled();
    go({ view: "assistants" });
    expect(
      screen.getByRole("heading", { name: "Select an Assistant" }),
    ).toBeTruthy();
  });
});
