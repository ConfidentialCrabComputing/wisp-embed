import { act, cleanup, render, renderHook } from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { usePageSlide, useSlideHold } from "../src/pageSlide.js";

interface Box {
  left: number;
  right?: number;
}

interface Recorded {
  name: string;
  keyframes: Keyframe[];
  options: unknown;
  cancel: () => void;
}

const positions = new Map<string, Box[]>();
const animations: Recorded[] = [];
const cssAnimations: { animationName: string; cancel: () => void }[] = [];
let reducedMotion = false;
const original = {
  rect: HTMLElement.prototype.getBoundingClientRect,
  animate: HTMLElement.prototype.animate,
  getAnimations: HTMLElement.prototype.getAnimations,
  matchMedia: window.matchMedia,
};

beforeAll(() => {
  window.matchMedia = (query: string) =>
    ({ matches: reducedMotion && query.includes("reduce") }) as MediaQueryList;
  HTMLElement.prototype.getBoundingClientRect = function () {
    const box = positions.get(this.dataset.slide ?? "")?.shift();
    return { left: box?.left ?? 0, right: box?.right ?? 0 } as DOMRect;
  };
  HTMLElement.prototype.animate = function (keyframes, options) {
    const animation = {
      name: this.dataset.slide ?? "",
      keyframes: keyframes as Keyframe[],
      options,
      cancel: vi.fn(),
    };
    animations.push(animation);
    return animation as unknown as Animation;
  };
  HTMLElement.prototype.getAnimations = () =>
    cssAnimations as unknown as Animation[];
});

afterAll(() => {
  HTMLElement.prototype.getBoundingClientRect = original.rect;
  HTMLElement.prototype.animate = original.animate;
  HTMLElement.prototype.getAnimations = original.getAnimations;
  window.matchMedia = original.matchMedia;
});

afterEach(() => {
  cleanup();
  positions.clear();
  animations.length = 0;
  cssAnimations.length = 0;
  reducedMotion = false;
  vi.useRealTimers();
});

let slide: ReturnType<typeof usePageSlide> | undefined;

interface LayoutProps {
  layout: string;
  names: string[];
  leaving?: string;
  floating?: string;
  hiddenName?: string;
}

function Layout({ layout, names, leaving, floating, hiddenName }: LayoutProps) {
  slide = usePageSlide(layout);
  return (
    <div ref={slide.root}>
      {names.map((name) => (
        <section
          key={name}
          data-slide={name}
          data-leaving={(name === leaving && "wide") || undefined}
          style={(name === floating && { position: "fixed" }) || undefined}
          hidden={name === hiddenName}
        />
      ))}
    </div>
  );
}

function renderLayout(names: string[]) {
  const view = render(<Layout layout="first" names={names} />);
  return {
    change(
      before: Record<string, Box>,
      after: Record<string, Box>,
      next: Omit<LayoutProps, "layout"> = { names },
      measured = true,
    ) {
      for (const [name, box] of Object.entries(before)) {
        positions.set(name, [box]);
      }
      if (measured) {
        act(() => slide?.measure());
      }
      for (const [name, box] of Object.entries(after)) {
        positions.set(name, [box]);
      }
      view.rerender(<Layout layout={JSON.stringify(after)} {...next} />);
    },
  };
}

function summary() {
  return animations.map((animation) => [
    animation.name,
    animation.keyframes[0]?.transform ?? animation.keyframes[0]?.clipPath,
    animation.keyframes[1]?.transform ?? animation.keyframes[1]?.clipPath,
  ]);
}

describe("the page slide", () => {
  it("slides the page from where it was to its new place", () => {
    renderLayout(["page"]).change(
      { page: { left: 248 } },
      { page: { left: 424 } },
    );
    expect(summary()).toEqual([["page", "translateX(-176px)", "none"]]);
    expect(animations[0]?.options).toEqual({
      duration: 220,
      easing: "cubic-bezier(0.23, 1, 0.32, 1)",
    });
  });

  it("slides the page and the Copilot together, each by its own distance", () => {
    renderLayout(["copilot", "page"]).change(
      { copilot: { left: 64 }, page: { left: 424 } },
      { copilot: { left: 248 }, page: { left: 608 } },
    );
    expect(summary()).toEqual([
      ["copilot", "translateX(-184px)", "none"],
      ["page", "translateX(-184px)", "none"],
    ]);
  });

  it("reveals a new Copilot from the old edge of the menu, without its own fade", () => {
    const fade = { animationName: "dialog-fade", cancel: vi.fn() };
    cssAnimations.push(fade);
    renderLayout(["menu", "page"]).change(
      { menu: { left: 0, right: 248 }, page: { left: 248 } },
      {
        menu: { left: 0, right: 248 },
        copilot: { left: 64 },
        page: { left: 424 },
      },
      { names: ["menu", "copilot", "page"] },
    );
    expect(summary()).toEqual([
      [
        "copilot",
        "inset(0 0 0 184px round 24px)",
        "inset(0 0 0 0px round 24px)",
      ],
      ["page", "translateX(-176px)", "none"],
    ]);
    expect(fade.cancel).toHaveBeenCalled();
  });

  it("lets the page uncover a new Copilot when the menu was already narrow", () => {
    renderLayout(["menu", "page"]).change(
      { menu: { left: 0, right: 64 }, page: { left: 64 } },
      {
        menu: { left: 0, right: 64 },
        copilot: { left: 64 },
        page: { left: 424 },
      },
      { names: ["menu", "copilot", "page"] },
    );
    expect(summary()).toEqual([["page", "translateX(-360px)", "none"]]);
  });

  it("reveals a hidden Copilot that shows again, as if it were new", () => {
    const names = ["menu", "copilot", "page"];
    const layout = render(
      <Layout layout="first" names={names} hiddenName="copilot" />,
    );
    positions.set("menu", [{ left: 0, right: 248 }]);
    positions.set("page", [{ left: 248 }]);
    act(() => slide?.measure());
    positions.set("menu", [{ left: 0, right: 248 }]);
    positions.set("copilot", [{ left: 64 }]);
    positions.set("page", [{ left: 424 }]);
    layout.rerender(<Layout layout="open" names={names} />);
    expect(summary()).toEqual([
      [
        "copilot",
        "inset(0 0 0 184px round 24px)",
        "inset(0 0 0 0px round 24px)",
      ],
      ["page", "translateX(-176px)", "none"],
    ]);
  });

  it("lets a floating Copilot keep its own entrance on a small screen", () => {
    renderLayout(["menu", "page"]).change(
      { menu: { left: 0, right: 600 }, page: { left: 0 } },
      {
        menu: { left: 0, right: 600 },
        copilot: { left: 8 },
        page: { left: 0 },
      },
      { names: ["menu", "copilot", "page"], floating: "copilot" },
    );
    expect(animations).toEqual([]);
  });

  it("hides a leaving Copilot towards the new edge of the menu and keeps it hidden", () => {
    renderLayout(["menu", "copilot", "page"]).change(
      {
        menu: { left: 0, right: 64 },
        copilot: { left: 64 },
        page: { left: 424 },
      },
      {
        menu: { left: 0, right: 248 },
        copilot: { left: 64 },
        page: { left: 248 },
      },
      { names: ["menu", "copilot", "page"], leaving: "copilot" },
    );
    expect(summary()).toEqual([
      [
        "copilot",
        "inset(0 0 0 0px round 24px)",
        "inset(0 0 0 184px round 24px)",
      ],
      ["page", "translateX(176px)", "none"],
    ]);
    expect(animations[0]?.options).toMatchObject({ fill: "forwards" });
  });

  it("does not slide for a change it did not measure", () => {
    renderLayout(["page"]).change(
      { page: { left: 248 } },
      { page: { left: 424 } },
      { names: ["page"] },
      false,
    );
    expect(animations).toEqual([]);
  });

  it("does not animate when the Member asks for less motion", () => {
    reducedMotion = true;
    renderLayout(["menu", "page"]).change(
      { menu: { left: 0, right: 248 }, page: { left: 248 } },
      {
        menu: { left: 0, right: 248 },
        copilot: { left: 64 },
        page: { left: 424 },
      },
      { names: ["menu", "copilot", "page"] },
    );
    expect(animations).toEqual([]);
  });

  it("stops a running slide and starts the next one from where the page is", () => {
    const layout = renderLayout(["page"]);
    layout.change({ page: { left: 248 } }, { page: { left: 424 } });
    layout.change({ page: { left: 300 } }, { page: { left: 248 } });
    expect(animations[0]?.cancel).toHaveBeenCalled();
    expect(animations[1]?.keyframes[0]).toEqual({
      transform: "translateX(52px)",
    });
  });
});

describe("the slide hold", () => {
  it("holds a value for the length of one slide", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSlideHold<"wide">());
    expect(result.current.held).toBeUndefined();
    act(() => result.current.hold("wide"));
    expect(result.current.held).toBe("wide");
    act(() => vi.advanceTimersByTime(219));
    expect(result.current.held).toBe("wide");
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.held).toBeUndefined();
  });

  it("holds nothing when the Member asks for less motion", () => {
    reducedMotion = true;
    const { result } = renderHook(() => useSlideHold<true>());
    act(() => result.current.hold(true));
    expect(result.current.held).toBeUndefined();
  });

  it("lets go at once on release, and a new hold counts again", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSlideHold<true>());
    act(() => result.current.hold(true));
    act(() => result.current.release());
    expect(result.current.held).toBeUndefined();
    act(() => result.current.hold(true));
    act(() => vi.advanceTimersByTime(200));
    act(() => result.current.hold(true));
    act(() => vi.advanceTimersByTime(200));
    expect(result.current.held).toBe(true);
    act(() => vi.advanceTimersByTime(20));
    expect(result.current.held).toBeUndefined();
  });
});
