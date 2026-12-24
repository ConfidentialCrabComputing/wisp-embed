/** Pressing it sends say as the words of the End User, or runs one tool of the site with these arguments. */
export interface ToolViewButton {
  label: string;
  say?: string;
  tool?: string;
  args?: Record<string, unknown>;
}

export interface ToolViewItem {
  title: string;
  detail?: string;
  price?: string;
  formerPrice?: string;
  image?: string;
  buttons: ToolViewButton[];
}

/** What a site tool shows in the Conversation once it ran: things to choose from, or what was done and how to take it back. */
export interface ToolView {
  title?: string;
  items: ToolViewItem[];
  note?: string;
  buttons: ToolViewButton[];
}

export const maxImageCharacters = 40_000;
const maxItems = 8;
const maxItemButtons = 5;
const maxButtons = 6;
const maxArgsCharacters = 4000;
const picture = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const toolName = /^[A-Za-z0-9_-]{1,64}$/;

type Shape = Record<string, unknown>;

const isShape = (value: unknown): value is Shape => typeof value === "object" && value !== null && !Array.isArray(value);
const lineOf = (value: unknown, maximum: number): string | undefined => {
  if (typeof value !== "string" || value.trim() === "") {
    return undefined;
  }
  return value.replaceAll(/\s+/g, " ").trim().slice(0, maximum);
};

function buttonOf(value: unknown): ToolViewButton[] {
  if (!isShape(value)) {
    return [];
  }
  const [label, say] = [lineOf(value.label, 60), lineOf(value.say, 300)];
  if (label && say) {
    return [{ label, say }];
  }
  if (!label || typeof value.tool !== "string" || !toolName.test(value.tool) || !isShape(value.args) || JSON.stringify(value.args).length > maxArgsCharacters) {
    return [];
  }
  return [{ label, tool: value.tool, args: value.args }];
}

const buttonsOf = (value: unknown, most: number) => (Array.isArray(value) && value.slice(0, most).flatMap(buttonOf)) || [];

function itemOf(value: unknown): ToolViewItem[] {
  const title = isShape(value) && lineOf(value.title, 120);
  if (!isShape(value) || !title) {
    return [];
  }
  const item: ToolViewItem = { title, buttons: buttonsOf(value.buttons, maxItemButtons) };
  for (const [name, maximum] of [["detail", 160], ["price", 40], ["formerPrice", 40]] as const) {
    const line = lineOf(value[name], maximum);
    if (line) {
      item[name] = line;
    }
  }
  if (typeof value.image === "string" && value.image.length <= maxImageCharacters && picture.test(value.image)) {
    item.image = value.image;
  }
  return [item];
}

/** What a site gave to show, cut to what the panel can draw; undefined when there is nothing in it. */
export function toolViewOf(value: unknown): ToolView | undefined {
  if (!isShape(value)) {
    return undefined;
  }
  const view: ToolView = { items: (Array.isArray(value.items) && value.items.slice(0, maxItems).flatMap(itemOf)) || [], buttons: buttonsOf(value.buttons, maxButtons) };
  for (const [name, maximum] of [["title", 160], ["note", 200]] as const) {
    const line = lineOf(value[name], maximum);
    if (line) {
      view[name] = line;
    }
  }
  if (!view.title && view.items.length === 0 && view.buttons.length === 0) {
    return undefined;
  }
  return view;
}
