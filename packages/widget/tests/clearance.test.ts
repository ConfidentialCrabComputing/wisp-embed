import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { actionsIn, freeLift } from "../src/loader/clearance.js";
import { taggedQuestions } from "../src/loader/pageQuestions.js";
import { questionsOf } from "../src/shared/messages.js";

const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height, width, height });
const launcher = box(320, 760, 56, 56);
const hidden = new Set<Element>();

beforeEach(() => {
  hidden.clear();
  Element.prototype.getBoundingClientRect = function boxOf(this: HTMLElement) {
    const [left = 0, top = 0, width = 0, height = 0] = (this.dataset.box ?? "").split(" ").map(Number);
    return box(left, top, width, height) as DOMRect;
  };
  document.elementsFromPoint = () => [...document.querySelectorAll("[data-box]")].filter((element) => !hidden.has(element));
});

afterEach(() => vi.restoreAllMocks());

it("rises above each button in its way, and gives up where nothing is free", () => {
  expect(freeLift(launcher, 0, [], 500)).toBe(0);
  expect(freeLift(launcher, 0, [box(0, 600, 390, 50)], 500)).toBe(0);
  const first = freeLift(launcher, 0, [box(20, 780, 350, 48)], 500) ?? 0;
  expect(launcher.bottom - first).toBeLessThan(780);
  const second = freeLift(launcher, 0, [box(20, 780, 350, 48), box(20, 700, 350, 48)], 500) ?? 0;
  expect(launcher.bottom - second).toBeLessThan(700);
  expect(freeLift(launcher, 0, Array.from({ length: 16 }, (_, index) => box(0, index * 50, 390, 40)), 500)).toBeUndefined();
});

it("finds the buttons that a press can reach, and no plain link", () => {
  const at = 'data-box="300 770 80 40"';
  const styled = "background-color:#123456;padding:10px 20px";
  const count = (html: string) => {
    document.body.innerHTML = html;
    return actionsIn(launcher).length;
  };
  expect(count(`<button ${at}>Buy</button><input type="submit" ${at}><a href="#" ${at} style="${styled}">Go</a>`)).toBe(3);
  expect(count(`<a href="#" ${at}>Read more</a><button disabled ${at}>Off</button><button aria-disabled="true" ${at}>Off</button><div inert><button ${at}>Behind</button></div>`)).toBe(0);
  expect(count('<button data-box="0 0 80 40">Far</button><button data-box="0 300 390 600">Card</button><button>None</button>')).toBe(0);
  expect(count(`<div data-wisp-widget><button ${at}>Own</button></div>`)).toBe(0);
  document.body.innerHTML = `<button ${at}>In a closed menu</button>`;
  hidden.add(document.body.firstElementChild as Element);
  expect(actionsIn(launcher)).toEqual([]);
});

it("reads the questions of a page, and nothing else", () => {
  expect(questionsOf([" In\nstock? ", "In stock?", 3, "", "a".repeat(121), "b", "c", "d", "e"])).toEqual(["In stock?", "b", "c", "d"]);
  expect(questionsOf([])).toEqual([]);
  expect(questionsOf("In stock?")).toBeUndefined();
  const tag = (content: string) => {
    document.head.innerHTML = '<meta name="wisp-questions">';
    document.head.firstElementChild?.setAttribute("content", content);
    return taggedQuestions("en");
  };
  expect(tag('["<b>Which bag?</b>"]')).toEqual(["<b>Which bag?</b>"]);
  expect([tag("not JSON"), tag('{"a":1}'), tag("")]).toEqual([undefined, undefined, undefined]);
  document.head.innerHTML = `<meta name="wisp-questions" content='["In stock?"]'><meta name="wisp-questions" lang="fr" content='["En stock ?"]'>`;
  expect([taggedQuestions("en"), taggedQuestions("fr")]).toEqual([["In stock?"], ["En stock ?"]]);
  document.head.innerHTML = "";
  expect(taggedQuestions("en")).toBeUndefined();
});
