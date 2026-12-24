import type { Presentation } from "@usewisp/embed-protocol/installation";
import { formatNames, themeIcons, themeNames } from "@usewisp/embed-protocol/themes";
import type { BlockPlace, CornerName, FormatName, ThemeName } from "@usewisp/embed-protocol/themes";

/** Windows where an open panel is a sheet at the bottom: phones and tablets. */
export const sheetQuery = "(max-width: 900px)";

/*
 * What the closed widget needs to draw itself on the site. The panel host
 * writes it into the script of each installation, so a published change
 * reaches the site without a new snippet and without another request.
 */
export interface LauncherConfig {
  format: FormatName;
  theme: ThemeName;
  accent: string;
  background: string;
  corners: CornerName;
  position: Presentation["position"];
  locale: Presentation["locale"];
  name: string;
  avatarImage: string;
  launcherImage: string;
  teaser: string;
  placeholder: string;
  blockTitle: string;
  blockTarget: string;
  blockPlace: BlockPlace;
  searchTarget: string;
  questions: string[];
  translations: Presentation["translations"];
}

export const defaultLauncher: LauncherConfig = {
  format: "bubble",
  theme: "light",
  accent: "#1c1b19",
  background: "#ffffff",
  corners: "rounded",
  position: "bottomRight",
  locale: "auto",
  name: "",
  avatarImage: "",
  launcherImage: "",
  teaser: "",
  placeholder: "",
  blockTitle: "",
  blockTarget: "",
  blockPlace: "after",
  searchTarget: "",
  questions: [],
  translations: {},
};

export function launcherConfigOf(presentation: Presentation): LauncherConfig {
  return {
    format: presentation.format,
    theme: presentation.theme,
    accent: presentation.accent,
    background: presentation.background,
    corners: presentation.corners,
    position: presentation.position,
    locale: presentation.locale,
    name: presentation.displayName,
    avatarImage: presentation.avatarImage,
    launcherImage: presentation.launcherImage,
    teaser: presentation.teaser,
    placeholder: presentation.placeholder,
    blockTitle: presentation.blockTitle,
    blockTarget: presentation.blockTarget,
    blockPlace: presentation.blockPlace,
    searchTarget: presentation.searchTarget,
    questions: presentation.starterQuestions,
    translations: presentation.translations,
  };
}

export function isFormat(value: unknown): value is FormatName {
  return formatNames.some((name) => name === value);
}

export function iconOf(config: LauncherConfig) {
  return themeIcons[config.theme];
}

/*
 * Reads a configuration written by the panel host or copied from the
 * Console. Both are Wisp's own output; an unknown format or theme, from a
 * newer version, falls back to the bubble or the light theme.
 */
export function parseLauncher(text: string): Partial<LauncherConfig> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof value !== "object" || value === null) {
    return {};
  }
  const config = { ...value } as Partial<LauncherConfig>;
  if (!isFormat(config.format)) {
    config.format = "bubble";
  }
  if (!themeNames.some((name) => name === config.theme)) {
    config.theme = "light";
  }
  return config;
}
