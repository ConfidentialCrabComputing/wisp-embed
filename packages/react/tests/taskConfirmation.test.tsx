import { act, cleanup, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json, sse, started } from "../../sdk/tests/helpers/scripted.js";
import { useConversation } from "../src/useConversation.js";
import { confirmWithSignal, TaskTools } from "../examples/taskConfirmation.js";
import type { Project, TaskDraft } from "../examples/taskConfirmation.js";
import { fakeService, gate, providerFor } from "./helpers.js";
import type { FakeService } from "./helpers.js";

afterEach(() => {
  cleanup();
});

const project: Project = { projectID: "p1", name: "Website" };
const card = () => screen.queryByRole("group", { name: "Confirm the new task" });

describe("confirmWithSignal", () => {
  it("rejects at once with the reason of a signal already aborted, and shows nothing", async () => {
    const controller = new AbortController();
    controller.abort(new Error("round closed"));
    const show = vi.fn(() => () => undefined);
    await expect(confirmWithSignal(show, controller.signal)).rejects.toThrow("round closed");
    expect(show).not.toHaveBeenCalled();
  });

  it("hides the confirmation and rejects when the signal aborts while it is shown", async () => {
    const controller = new AbortController();
    const hide = vi.fn();
    const answered = confirmWithSignal(() => hide, controller.signal);
    expect(hide).not.toHaveBeenCalled();
    controller.abort(new Error("round closed"));
    await expect(answered).rejects.toThrow("round closed");
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it("resolves with the first answer, hides once, and leaves no abort listener on the signal", async () => {
    const signal = new AbortController().signal;
    const added = vi.spyOn(signal, "addEventListener");
    const removed = vi.spyOn(signal, "removeEventListener");
    const hide = vi.fn();
    let answer: (accepted: boolean) => void = () => undefined;
    const answered = confirmWithSignal((given) => {
      answer = given;
      return hide;
    }, signal);
    answer(false);
    answer(true);
    await expect(answered).resolves.toBe(false);
    expect(hide).toHaveBeenCalledTimes(1);
    expect(added).toHaveBeenCalledWith("abort", expect.any(Function), { once: true });
    expect(removed).toHaveBeenCalledWith("abort", added.mock.calls[0]?.[1]);
  });

  it("rejects with the error of a show() that throws, and leaves no abort listener on the signal", async () => {
    const signal = new AbortController().signal;
    const added = vi.spyOn(signal, "addEventListener");
    const removed = vi.spyOn(signal, "removeEventListener");
    const answered = confirmWithSignal(() => {
      throw new Error("no room for the card");
    }, signal);
    await expect(answered).rejects.toThrow("no room for the card");
    expect(removed).toHaveBeenCalledWith("abort", added.mock.calls[0]?.[1]);
  });

  it("hides a confirmation once when the signal aborts while it is being shown", async () => {
    const controller = new AbortController();
    const hide = vi.fn();
    const answered = confirmWithSignal(() => {
      controller.abort(new Error("round closed"));
      return hide;
    }, controller.signal);
    await expect(answered).rejects.toThrow("round closed");
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it("settles with the answer even when hiding the confirmation throws", async () => {
    let answer: (accepted: boolean) => void = () => undefined;
    const answered = confirmWithSignal((given) => {
      answer = given;
      return () => {
        throw new Error("card already gone");
      };
    }, new AbortController().signal);
    expect(() => answer(true)).toThrow("card already gone");
    await expect(answered).resolves.toBe(true);
  });

  it("hides a confirmation answered while it is being shown", async () => {
    const hide = vi.fn();
    const answered = confirmWithSignal((answer) => {
      answer(true);
      return hide;
    }, new AbortController().signal);
    await expect(answered).resolves.toBe(true);
    expect(hide).toHaveBeenCalledTimes(1);
  });
});

function roundService(): FakeService {
  const service = fakeService();
  service.cancellation = true;
  service.turns.push(() => sse([started("t1"), { kind: "tool.call", callID: "c1", name: "createTask", arguments: { projectID: "p1", title: "Fix the footer" } }, { kind: "turn.toolResultsRequired" }]));
  return service;
}

function renderTools(service: FakeService, readProject: (projectID: string, signal: AbortSignal) => Promise<Project>, createTask: (task: TaskDraft, signal: AbortSignal) => Promise<{ taskID: string }>) {
  const Provider = providerFor(service);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider>
      <TaskTools readProject={readProject} createTask={createTask} />
      {children}
    </Provider>
  );
  const { result } = renderHook(() => useConversation(), { wrapper });
  act(() => {
    result.current.startSession();
  });
  act(() => {
    void result.current.sendUserMessage("Add a task to fix the footer");
  });
  return result;
}

describe("the task confirmation example", () => {
  it("creates the task once the End User accepts the card built from the call's arguments", async () => {
    const service = roundService();
    service.turns.push(() => sse([started("t2"), { kind: "text.delta", text: "Created." }, { kind: "turn.completed" }]));
    const createTask = vi.fn(async () => ({ taskID: "task-9" }));
    renderTools(service, async () => project, createTask);
    await waitFor(() => expect(card()?.textContent).toContain("Create the task “Fix the footer” in Website (p1)?"));
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(createTask).toHaveBeenCalledWith({ projectID: "p1", title: "Fix the footer" }, expect.any(AbortSignal));
    await waitFor(() => expect(service.requests.some((request) => request.body.includes("task-9"))).toBe(true));
    expect(card()).toBeNull();
  });

  it("creates nothing and tells the model the End User declined when the End User cancels the card", async () => {
    const service = roundService();
    service.turns.push(() => sse([started("t2"), { kind: "text.delta", text: "Not created." }, { kind: "turn.completed" }]));
    const createTask = vi.fn(async () => ({ taskID: "task-9" }));
    renderTools(service, async () => project, createTask);
    await waitFor(() => expect(card()).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(service.requests.some((request) => request.body.includes('"status":"declined"'))).toBe(true));
    expect(createTask).not.toHaveBeenCalled();
    expect(card()).toBeNull();
  });

  it("shows no card and creates nothing when the round is cancelled during the lookup before the card", async () => {
    const service = roundService();
    service.others.push(() => json({ state: "finished" }));
    service.turns.push(() => sse([started("t2"), { kind: "turn.failed", failure: { reason: "cancelled" } }]));
    const looking = gate();
    const found = gate();
    const createTask = vi.fn(async () => ({ taskID: "task-9" }));
    const result = renderTools(
      service,
      async () => {
        looking.open();
        await found.opened;
        return project;
      },
      createTask,
    );
    await looking.opened;
    act(() => {
      result.current.startSession({ cancelRunning: true });
    });
    await waitFor(() => expect(service.requests.some((request) => request.body.includes('"cancelled":true'))).toBe(true), { timeout: 5_000 });
    await act(async () => {
      found.open();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(card()).toBeNull();
    expect(createTask).not.toHaveBeenCalled();
  }, 10_000);

  it("hides the card and creates nothing when the round is cancelled while the card is shown", async () => {
    const service = roundService();
    service.others.push(() => json({ state: "finished" }));
    service.turns.push(() => sse([started("t2"), { kind: "turn.failed", failure: { reason: "cancelled" } }]));
    const createTask = vi.fn(async () => ({ taskID: "task-9" }));
    const result = renderTools(service, async () => project, createTask);
    await waitFor(() => expect(card()).not.toBeNull());
    act(() => {
      result.current.startSession({ cancelRunning: true });
    });
    await waitFor(() => expect(card()).toBeNull());
    expect(createTask).not.toHaveBeenCalled();
  }, 10_000);
});
