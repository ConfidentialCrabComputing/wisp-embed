import { z } from "zod";
import { madeBySchema } from "./houseStyle.js";
import { blockPlaces, cornerNames, fontNames, formatNames, themeNames, themeStyles } from "./themes.js";

const line = (maximum: number) => z.string().trim().max(maximum).regex(/^[^\r\n]*$/, { message: "Write it on one line" });
const color = z.string().regex(/^#[0-9a-f]{6}$/, { message: "Write a color as #rrggbb" });
const imagePattern = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
export const maxIconCharacters = 60_000;
export const maxHeaderImageCharacters = 400_000;
export const maxAppearanceBytes = 640 * 1024;

const image = (maximum: number) => z.string().max(maximum, { message: "The image is too large" }).regex(imagePattern, { message: "Use a PNG, JPEG or WebP image" });

function isHelpURL(value: string): boolean {
  if (value === "") {
    return true;
  }
  return URL.canParse(value) && ["https:", "mailto:", "tel:"].includes(new URL(value).protocol);
}

const texts = {
  welcome: z.string().trim().max(400),
  starterQuestions: z.array(line(120).min(1)).max(4, { message: "Write 4 questions at most" }),
  teaser: line(120),
  placeholder: line(80),
  blockTitle: line(80),
};

/** The texts of one more language. What it leaves out or empty shows as the main text. */
const translationSchema = z.strictObject(texts).partial();

export const presentationSchema = z.strictObject({
  displayName: line(60).min(1, { message: "Enter a name" }),
  welcome: texts.welcome,
  avatarImage: z.union([z.literal(""), image(maxIconCharacters)]),
  launcherImage: z.union([z.literal(""), image(maxIconCharacters)]),
  headerImage: z.union([z.enum(["theme", "none"]), image(maxHeaderImageCharacters)]),
  theme: z.enum(themeNames),
  font: z.enum(fontNames),
  corners: z.enum(cornerNames),
  accent: color,
  headerColor: color,
  background: color,
  assistantMessage: color,
  visitorMessage: color,
  starterQuestions: texts.starterQuestions,
  helpURL: line(300).refine(isHelpURL, { message: "Write an https://, mailto: or tel: address" }),
  position: z.enum(["bottomRight", "bottomLeft"]),
  locale: z.enum(["auto", "en", "fr"]),
  readPage: z.boolean(),
  pageSelector: line(200),
  format: z.enum(formatNames).default("bubble"),
  teaser: texts.teaser.default(""),
  placeholder: texts.placeholder.default(""),
  blockTitle: texts.blockTitle.default(""),
  blockTarget: line(200).default(""),
  blockPlace: z.enum(blockPlaces).default("after"),
  searchTarget: line(200).default(""),
  ownPage: z.boolean().default(false),
  translations: z.strictObject({ en: translationSchema, fr: translationSchema }).partial().default({}),
});

export type Presentation = z.output<typeof presentationSchema>;

export function defaultPresentation(name: string): Presentation {
  return {
    displayName: name.replaceAll(/\s+/g, " ").trim().slice(0, 60) || "Assistant",
    welcome: "",
    avatarImage: "",
    launcherImage: "",
    headerImage: "theme",
    theme: "light",
    ...themeStyles.light,
    starterQuestions: [],
    helpURL: "",
    position: "bottomRight",
    locale: "auto",
    readPage: true,
    pageSelector: "",
    format: "bubble",
    teaser: "",
    placeholder: "",
    blockTitle: "",
    blockTarget: "",
    blockPlace: "after",
    searchTarget: "",
    ownPage: false,
    translations: {},
  };
}

export const publishedPresentationSchema = z.strictObject({ version: z.int(), publishedAt: z.string(), presentation: presentationSchema });

export const appearanceSchema = z.object({
  assistantID: z.uuid(),
  draft: presentationSchema,
  published: publishedPresentationSchema.nullable(),
  updatedAt: z.string().nullable(),
});

export type Appearance = z.output<typeof appearanceSchema>;

export const installationSchema = z.object({
  installationID: z.uuid(),
  assistantID: z.uuid(),
  siteOrigin: z.string(),
  panelOrigin: z.string(),
  active: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Installation = z.output<typeof installationSchema>;

export const installationListSchema = z.object({ panelBase: z.string(), installations: z.array(installationSchema) });

export const publicInstallationSchema = z.object({
  installationID: z.uuid(),
  assistantID: z.uuid(),
  siteOrigin: z.string(),
  panelOrigin: z.string(),
  version: z.int(),
  presentation: presentationSchema,
  madeBy: madeBySchema.nullable().default(null),
});

export type PublicInstallation = z.output<typeof publicInstallationSchema>;

export const installationsPath = "/v1/installations";

export function installationPath(installationID: string): string {
  return `${installationsPath}/${encodeURIComponent(installationID)}`;
}

export function appearancePath(assistantID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/appearance`;
}

export function publicInstallationPath(installationID: string): string {
  return `/v1/public-installations/${encodeURIComponent(installationID)}`;
}
