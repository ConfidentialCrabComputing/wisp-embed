import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Select } from "../src/select.js";

afterEach(() => {
  cleanup();
});

const options = [
  { value: "org:member", label: "Member" },
  { value: "org:admin", label: "Admin" },
];

function renderSelect(onChange = vi.fn()) {
  render(
    <Select
      label="Role for Bob"
      value="org:member"
      options={options}
      onChange={onChange}
    />,
  );
  return {
    onChange,
    trigger: screen.getByRole("combobox", { name: "Role for Bob" }),
  };
}

describe("the Console select", () => {
  it("shows the chosen value and opens a listbox in the document body", () => {
    const { trigger } = renderSelect();
    expect(trigger.textContent).toBe("Member");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    const list = screen.getByRole("listbox", { name: "Role for Bob" });
    expect(list.parentElement).toBe(document.body);
    expect(
      screen
        .getByRole("option", { name: "Member" })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("chooses with the arrow keys and Enter, and does not report the same value", () => {
    const { onChange, trigger } = renderSelect();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const list = screen.getByRole("listbox");
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("org:admin");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("closes on Escape and on an outside click without a change", () => {
    const { onChange, trigger } = renderSelect();
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });
});
