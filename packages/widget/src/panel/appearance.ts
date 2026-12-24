import { isColor, textColorOn } from "@usewisp/embed-protocol/accentColor";
import type { Presentation } from "@usewisp/embed-protocol/installation";
import type { CornerName } from "@usewisp/embed-protocol/themes";
import coverBlush from "../assets/coverBlush.jpg";
import coverCarbon from "../assets/coverCarbon.jpg";
import coverLight from "../assets/coverLight.jpg";
import coverMidnight from "../assets/coverMidnight.jpg";
import coverOlive from "../assets/coverOlive.jpg";
import type { Overrides } from "../shared/messages.js";

const covers = { light: coverLight, midnight: coverMidnight, blush: coverBlush, olive: coverOlive, carbon: coverCarbon };

export const panelRadius: Record<CornerName, number> = { rounded: 20, rounder: 24, soft: 14, sharp: 9 };

export function coverOf(presentation: Pick<Presentation, "headerImage" | "theme">): string | undefined {
  if (presentation.headerImage === "none") {
    return undefined;
  }
  if (presentation.headerImage === "theme") {
    return covers[presentation.theme];
  }
  return presentation.headerImage;
}

export function withOverrides(presentation: Presentation, overrides: Overrides): Presentation {
  if (overrides.color && isColor(overrides.color)) {
    return { ...presentation, accent: overrides.color };
  }
  return presentation;
}

export function applyAppearance(presentation: Presentation): void {
  const root = document.documentElement;
  root.dataset.font = presentation.font;
  root.dataset.corners = presentation.corners;
  const colors = { accent: presentation.accent, header: presentation.headerColor, background: presentation.background, assistant: presentation.assistantMessage, visitor: presentation.visitorMessage };
  for (const [name, color] of Object.entries(colors)) {
    root.style.setProperty(`--${name}`, color);
    root.style.setProperty(`--on-${name}`, `color-mix(in srgb, ${textColorOn(color)} 93%, ${color})`);
  }
  root.style.colorScheme = "light";
  if (textColorOn(presentation.background) === "#ffffff") {
    root.style.colorScheme = "dark";
  }
}
