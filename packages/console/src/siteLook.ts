import type { Presentation } from "@usewisp/embed-protocol/installation";
import { textColorOn } from "@usewisp/embed-protocol/accentColor";
import { themeStyles } from "@usewisp/embed-protocol/themes";

const readableContrast = 3;
const messageTint = 0.16;

function channelsOf(color: string): number[] {
  return [1, 3, 5].map((start) => Number.parseInt(color.slice(start, start + 2), 16));
}

function luminance(color: string): number {
  const [red = 0, green = 0, blue = 0] = channelsOf(color).map((value) => {
    const share = value / 255;
    if (share <= 0.03928) {
      return share / 12.92;
    }
    return ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function contrastOf(first: string, second: string): number {
  const [dark = 0, light = 0] = [luminance(first), luminance(second)].sort((one, other) => one - other);
  return (light + 0.05) / (dark + 0.05);
}

function mix(from: string, to: string, share: number): string {
  const target = channelsOf(to);
  const mixed = channelsOf(from).map((value, index) => Math.round(value + ((target[index] ?? value) - value) * share));
  return `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/** The color itself when a button in it stands out on this background, or the nearest darker or lighter one that does. */
export function readableOn(color: string, background: string): string {
  const shades = Array.from({ length: 21 }, (_, step) => mix(color, textColorOn(background), step / 20));
  return shades.find((shade) => contrastOf(shade, background) >= readableContrast) ?? textColorOn(background);
}

/*
 * A look in the color of a site. What had the former accent takes the new
 * one, the visitor's messages take a tint of it, and the drawn header, whose
 * colors belong to the theme, gives way to the plain color. The accent of
 * the theme itself is used as it is.
 */
export function inColor(look: Presentation, color: string): Presentation {
  const own = themeStyles[look.theme];
  if (color === own.accent) {
    return { ...look, ...own, font: look.font, corners: look.corners, headerImage: "theme" };
  }
  const accent = readableOn(color, look.background);
  let visitorMessage = mix(look.background, accent, messageTint);
  if (look.visitorMessage === look.accent) {
    visitorMessage = accent;
  }
  return { ...look, accent, headerColor: accent, headerImage: "none", visitorMessage };
}
