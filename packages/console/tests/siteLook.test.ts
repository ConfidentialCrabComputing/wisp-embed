import { expect, it } from "vitest";
import { defaultPresentation } from "@usewisp/embed-protocol/installation";
import { themeStyles } from "@usewisp/embed-protocol/themes";
import { contrastOf, inColor, readableOn } from "../src/siteLook.js";

const light = defaultPresentation("North Street");

it("keeps a color that stands out, and darkens or lightens one that does not", () => {
  expect(readableOn("#2457c5", "#ffffff")).toBe("#2457c5");
  for (const [color, background] of [["#ffffff", "#ffffff"], ["#fff3b0", "#ffffff"], ["#111111", "#191c1d"], ["#000000", "#000000"]] as const) {
    expect(contrastOf(readableOn(color, background), background), color).toBeGreaterThanOrEqual(3);
  }
});

it("takes the color of the site for the accent and the header, with a tint for the visitor", () => {
  const look = inColor(light, "#7a1f3d");
  expect(look).toMatchObject({ accent: "#7a1f3d", headerColor: "#7a1f3d", headerImage: "none", background: "#ffffff", displayName: "North Street" });
  expect(contrastOf(look.visitorMessage, "#ffffff")).toBeLessThan(2);
  expect(inColor(look, themeStyles.light.accent)).toEqual(light);
});

it("fills the visitor's messages with the color where the theme does", () => {
  const carbon = { ...light, theme: "carbon" as const, ...themeStyles.carbon };
  const look = inColor(carbon, "#ff8800");
  expect(look.visitorMessage).toBe(look.accent);
});
