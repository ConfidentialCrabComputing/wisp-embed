import type { HouseStyle } from "@usewisp/embed-protocol/houseStyle";
import type { Presentation } from "@usewisp/embed-protocol/installation";
import type { ManagementAPI } from "./managementAPI.js";
import { valueOf } from "./siteInstallations.js";

/** What a new site starts with, from the House Style of the Organization. */
export interface House {
  style: HouseStyle;
  look?: Presentation;
}

const anywhere: Presentation["format"][] = ["bubble", "teaser", "bar", "side"];

/*
 * The look of a new site in the style of the model. The words, the pictures
 * and the places in the page belong to the site of the model, so they stay
 * behind, and a format that needs such a place gives way to the bubble.
 */
export function inHouseLook(look: Presentation, model: Presentation | undefined): Presentation {
  if (!model) {
    return look;
  }
  const { theme, font, corners, accent, headerColor, background, assistantMessage, visitorMessage, position } = model;
  let { format, headerImage } = model;
  if (!anywhere.includes(format)) {
    format = "bubble";
  }
  if (headerImage !== "theme" && headerImage !== "none") {
    headerImage = "none";
  }
  return { ...look, theme, font, corners, accent, headerColor, background, assistantMessage, visitorMessage, position, format, headerImage };
}

/** The House Style with the look of its model, or an error: a site set up without it would stay so. A model that was deleted since is left out. */
export async function readHouse(api: Pick<ManagementAPI, "readHouseStyle" | "readAppearance">): Promise<House> {
  const { houseStyle: style } = valueOf(await api.readHouseStyle());
  if (style.modelAssistantID === null) {
    return { style };
  }
  const model = await api.readAppearance(style.modelAssistantID);
  if (model.kind === "refused" && model.status === 404) {
    return { style };
  }
  const { published, draft } = valueOf(model);
  return { style, look: published?.presentation ?? draft };
}
