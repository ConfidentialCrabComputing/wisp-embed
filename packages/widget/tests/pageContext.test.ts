import { fitsContextualUpdate } from "@usewisp/embed-protocol/contextualUpdate";
import { expect, it } from "vitest";
import { pageUpdates } from "../src/panel/pageContext.js";

const page = { title: "Lens", path: "/lens", description: "", products: "", text: "é€😀".repeat(9000) };

it("cuts a long page into at most six updates that each fit", () => {
  const updates = pageUpdates(page, {}, false);
  expect(updates).toHaveLength(6);
  expect(updates.every(fitsContextualUpdate)).toBe(true);
  expect(updates.at(-1)).toContain("was cut");
});

it("names what the new page lacks, and withdraws a page that is no longer shared", () => {
  expect(pageUpdates({ ...page, text: "" }, {}, true)[0]).toContain("Facts given by the site: none");
  expect(pageUpdates(null, {}, true)).toHaveLength(1);
  expect(pageUpdates(null, {}, false)).toEqual([]);
});
