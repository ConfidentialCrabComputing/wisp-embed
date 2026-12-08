import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Select } from "../src/select.js";

const windowHeight = window.innerHeight;

afterEach(() => {
  cleanup();
  window.innerHeight = windowHeight;
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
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

  it("scrolls only the list to the active option, on open and on a key, and moves the highlight only when the pointer moves", () => {
    const rowHeight = 40;
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(
      function (this: HTMLElement) {
        const siblings = Array.from(this.parentElement?.children ?? []);
        return siblings.indexOf(this) * rowHeight;
      },
    );
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(
      rowHeight,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    const pageScroll = vi.fn();
    Element.prototype.scrollIntoView = pageScroll;
    const months = Array.from({ length: 12 }, (_, index) => ({
      value: `m${index}`,
      label: `Month ${index}`,
    }));
    render(
      <Select label="Month" value="m11" options={months} onChange={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Month" }));
    const list = screen.getByRole("listbox", { name: "Month" });
    expect(list.scrollTop).toBe(12 * rowHeight - 100);
    fireEvent.keyDown(list, { key: "Home" });
    expect(list.scrollTop).toBe(0);
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(list.scrollTop).toBe(0);
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(list.scrollTop).toBe(3 * rowHeight - 100);
    const ninth = screen.getByRole("option", { name: "Month 9" });
    const keyed = screen.getByRole("option", { name: "Month 2" });
    const tenth = screen.getByRole("option", { name: "Month 10" });
    const still = { clientX: 20, clientY: 360, movementX: 0, movementY: 0 };
    fireEvent.pointerMove(ninth, still);
    expect(keyed.hasAttribute("data-active")).toBe(true);
    fireEvent.pointerMove(ninth, { ...still, clientY: 364, movementY: 4 });
    expect(list.scrollTop).toBe(3 * rowHeight - 100);
    expect(ninth.hasAttribute("data-active")).toBe(true);
    fireEvent.keyDown(list, { key: "ArrowUp" });
    fireEvent.pointerMove(tenth, { ...still, clientY: 364 });
    expect(
      screen
        .getByRole("option", { name: "Month 8" })
        .hasAttribute("data-active"),
    ).toBe(true);
    fireEvent.pointerMove(tenth, { ...still, clientY: 404 });
    expect(tenth.hasAttribute("data-active")).toBe(true);
    fireEvent.keyDown(list, { key: "End" });
    expect(list.scrollTop).toBe(12 * rowHeight - 100);
    expect(pageScroll).not.toHaveBeenCalled();
    expect(screen.getByRole("listbox", { name: "Month" })).toBeTruthy();
    fireEvent.keyDown(list, { key: "Escape" });
    const trigger = screen.getByRole("combobox", { name: "Month" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const reopened = screen.getByRole("listbox", { name: "Month" });
    fireEvent.pointerMove(screen.getByRole("option", { name: "Month 3" }), {
      ...still,
      clientY: 500,
    });
    expect(
      within(reopened)
        .getByRole("option", { name: "Month 11" })
        .hasAttribute("data-active"),
    ).toBe(true);
  });

  it("shows the list's top padding when Home goes back to the first option", () => {
    const padding = 4;
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(
      function (this: HTMLElement) {
        const siblings = Array.from(this.parentElement?.children ?? []);
        return padding + siblings.indexOf(this) * 40;
      },
    );
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    const months = Array.from({ length: 12 }, (_, index) => ({
      value: `m${index}`,
      label: `Month ${index}`,
    }));
    render(
      <Select label="Month" value="m11" options={months} onChange={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Month" }));
    const list = screen.getByRole("listbox", { name: "Month" });
    expect(list.scrollTop).toBeGreaterThan(0);
    fireEvent.keyDown(list, { key: "Home" });
    expect(list.scrollTop).toBe(0);
  });

  it("fits a long list in a short window, scrolls inside it, and closes when the page scrolls", () => {
    window.innerHeight = 300;
    const months = Array.from({ length: 12 }, (_, index) => ({
      value: `m${index}`,
      label: `Month ${index}`,
    }));
    render(
      <Select label="Month" value="m0" options={months} onChange={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Month" }));
    const list = screen.getByRole("listbox", { name: "Month" });
    expect(list.style.maxHeight).toBe("288px");
    expect(list.style.top).toBe("4px");
    fireEvent.scroll(list);
    expect(screen.queryByRole("listbox")).toBeTruthy();
    fireEvent.scroll(document);
    expect(screen.queryByRole("listbox")).toBeNull();
    const trigger = screen.getByRole("combobox", { name: "Month" });
    trigger.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 0, y: 250, width: 100, height: 30 });
    fireEvent.click(trigger);
    const above = screen.getByRole("listbox", { name: "Month" });
    expect(above.style.maxHeight).toBe("238px");
    expect(above.style.bottom).toBe("54px");
    fireEvent.keyDown(above, { key: "Escape" });
    window.innerHeight = 30;
    trigger.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 0, y: 0, width: 100, height: 30 });
    fireEvent.click(trigger);
    expect(screen.getByRole("listbox", { name: "Month" }).style.maxHeight).toBe(
      "44px",
    );
  });
});
