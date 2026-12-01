import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RowActions } from "../src/rowActions.js";

afterEach(() => {
  cleanup();
});

function renderActions(onConfirm: () => Promise<unknown>, disabled = false) {
  render(
    <RowActions
      label="Actions for Ada"
      actionLabel="Remove member"
      question="Remove Ada from this Organization?"
      failure="The member could not be removed."
      disabled={disabled}
      onConfirm={onConfirm}
    />,
  );
}

describe("the row actions menu", () => {
  it("asks before it runs the action, and closes once the action succeeds", async () => {
    const onConfirm = vi.fn(async () => undefined);
    renderActions(onConfirm);
    fireEvent.click(screen.getByRole("button", { name: "Actions for Ada" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    expect(screen.getByText("Remove Ada from this Organization?")).toBeTruthy();
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.queryByText("Remove Ada from this Organization?"),
      ).toBeNull(),
    );
  });

  it("does nothing on Cancel and keeps the menu open on a failure", async () => {
    const onConfirm = vi.fn(async () => {
      throw new Error("refused");
    });
    renderActions(onConfirm);
    fireEvent.click(screen.getByRole("button", { name: "Actions for Ada" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Remove Ada from this Organization?")).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Actions for Ada" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("The member could not be removed.")).toBeTruthy();
  });

  it("offers no action when disabled", () => {
    renderActions(async () => undefined, true);
    expect(
      (
        screen.getByRole("button", {
          name: "Actions for Ada",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("closes on a press outside, but not while the action runs", async () => {
    let finish: (value: unknown) => void = () => undefined;
    const onConfirm = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderActions(onConfirm);
    fireEvent.click(screen.getByRole("button", { name: "Actions for Ada" }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("button", { name: "Remove member" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Actions for Ada" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove member" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    fireEvent.pointerDown(document.body);
    expect(screen.getByText("Remove Ada from this Organization?")).toBeTruthy();
    finish(undefined);
    await waitFor(() =>
      expect(
        screen.queryByText("Remove Ada from this Organization?"),
      ).toBeNull(),
    );
  });
});
