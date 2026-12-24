import { isColor } from "@usewisp/embed-protocol/accentColor";
import { isInstallationID } from "@usewisp/embed-protocol/panelOrigin";
import { themeIcons, themeNames } from "@usewisp/embed-protocol/themes";
import { defaultLauncher, isFormat, parseLauncher } from "../shared/launcherConfig.js";
import type { LauncherConfig } from "../shared/launcherConfig.js";
import { localeOf, textsIn } from "../shared/locale.js";
import type { Locale } from "../shared/locale.js";
import type { Overrides, Position } from "../shared/messages.js";

export interface LoaderOptions {
  installationID: string;
  unavailable: boolean;
  config: LauncherConfig;
  locale: Locale;
  label: string;
  height: number;
  offsetX: number;
  offsetY: number;
  overrides: Overrides;
}

interface WrittenConfig {
  installationID?: string;
  unavailable?: boolean;
}

const positions: Record<string, Position> = { "bottom-right": "bottomRight", "bottom-left": "bottomLeft" };
const tryFormat = /^#wisp-format=([a-z]+)$/;

function pixels(value: string | undefined, fallback: number, maximum: number): number {
  const parsed = Number(value ?? "");
  if (!value || !Number.isFinite(parsed) || parsed < 0 || parsed > maximum) {
    return fallback;
  }
  return parsed;
}

function attributesOf(data: DOMStringMap): Partial<LauncherConfig> {
  const config: Partial<LauncherConfig> = {};
  const position = positions[data.position ?? ""];
  if (position) {
    config.position = position;
  }
  if (data.color && isColor(data.color)) {
    config.accent = data.color.toLowerCase();
  }
  if (data.locale === "en" || data.locale === "fr") {
    config.locale = data.locale;
  }
  const theme = themeNames.find((name) => themeIcons[name] === data.icon);
  if (theme) {
    config.theme = theme;
  }
  if (isFormat(data.format)) {
    config.format = data.format;
  }
  if (data.target) {
    config.format = "block";
    config.blockTarget = data.target;
    config.blockPlace = "inside";
  }
  return config;
}

function overridesOf(attributes: Partial<LauncherConfig>, locale: Locale): Overrides {
  const overrides: Overrides = { locale };
  if (attributes.accent) {
    overrides.color = attributes.accent;
  }
  return overrides;
}

function inLanguage(config: LauncherConfig, locale: Locale): LauncherConfig {
  const { starterQuestions, teaser, placeholder, blockTitle } = textsIn(locale, { ...config, welcome: "", starterQuestions: config.questions }, config.translations);
  return { ...config, questions: starterQuestions, teaser, placeholder, blockTitle };
}

function writtenByHost(): string {
  if (typeof wispLauncher === "string") {
    return wispLauncher;
  }
  return "{}";
}

/*
 * Reads the widget's settings, from the weakest to the strongest: the
 * defaults, what the panel host wrote into this script or the Console into
 * data-launcher, the attributes of the tag, and #wisp-format=… in the
 * address, which lets a Member try another format without publishing it.
 * The panel gets the language chosen here, so both always speak the same one.
 */
export function readOptions(script: HTMLOrSVGElement | undefined): LoaderOptions | undefined {
  const data = script?.dataset ?? {};
  const written = writtenByHost();
  const host = JSON.parse(written) as WrittenConfig;
  const installationID = (host.installationID ?? data.installationId ?? "").toLowerCase();
  if (!isInstallationID(installationID)) {
    return undefined;
  }
  const attributes = attributesOf(data);
  const config = { ...defaultLauncher, ...parseLauncher(data.launcher ?? written), ...attributes };
  const tried = tryFormat.exec(location.hash)?.[1];
  if (isFormat(tried)) {
    config.format = tried;
  }
  const locale = localeOf(config.locale);
  return {
    installationID,
    unavailable: host.unavailable === true,
    config: inLanguage(config, locale),
    locale,
    label: data.label?.trim().slice(0, 40) ?? "",
    height: Math.max(360, pixels(data.height, 460, 2000)),
    offsetX: pixels(data.offsetX, 28, 400),
    offsetY: pixels(data.offsetY, 28, 400),
    overrides: overridesOf(attributes, locale),
  };
}
