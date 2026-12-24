import type { IconName } from "@usewisp/embed-protocol/themes";
import { iconPaths } from "../shared/iconPaths.js";
import { iconOf } from "../shared/launcherConfig.js";
import type { LauncherConfig } from "../shared/launcherConfig.js";
import { wispFace, wispFaceBox } from "../shared/wispFace.js";
import type { DrawnNode } from "../shared/wispFace.js";

const svgNamespace = "http://www.w3.org/2000/svg";

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const created = document.createElement(tag);
  created.className = className;
  created.textContent = text;
  return created;
}

export function button(className: string, text = ""): HTMLButtonElement {
  const created = element("button", className, text);
  created.type = "button";
  return created;
}

function svg(box: string, className: string): SVGSVGElement {
  const drawn = document.createElementNS(svgNamespace, "svg");
  drawn.setAttribute("viewBox", box);
  drawn.setAttribute("aria-hidden", "true");
  drawn.setAttribute("class", className);
  return drawn;
}

export function icon(name: IconName | "down" | "send" | "close" | "search"): SVGSVGElement {
  const { box, stroke, paths } = iconPaths[name];
  const drawn = svg(`0 0 ${box} ${box}`, `icon ${name}`);
  for (const { d, filled } of paths) {
    const path = document.createElementNS(svgNamespace, "path");
    path.setAttribute("d", d);
    path.setAttribute("stroke-width", String(stroke));
    path.setAttribute("class", "line");
    if (filled) {
      path.setAttribute("class", "filled");
    }
    drawn.append(path);
  }
  return drawn;
}

function build([tag, attributes, children]: DrawnNode): SVGElement {
  const node = document.createElementNS(svgNamespace, tag);
  for (const [name, value] of Object.entries(attributes)) {
    node.setAttribute(name, value);
  }
  node.append(...children.map(build));
  return node;
}

function picture(source: string, fallback: () => Element): HTMLImageElement {
  const image = document.createElement("img");
  image.alt = "";
  image.onerror = () => image.replaceWith(fallback());
  image.src = source;
  return image;
}

/** The launcher's own image, or the icon of its theme when there is none or the site refuses it. */
export function launcherFace(config: LauncherConfig): Element {
  const drawn = () => icon(iconOf(config));
  if (config.launcherImage) {
    return picture(config.launcherImage, drawn);
  }
  return drawn();
}

export function avatar(config: LauncherConfig): HTMLElement {
  const box = element("i", "avatar");
  const drawn = (): Element => {
    if (config.theme !== "light") {
      box.className = "avatar mark";
      return icon(iconOf(config));
    }
    box.className = "avatar wisp";
    const face = svg(wispFaceBox, "face");
    face.setAttribute("preserveAspectRatio", "none");
    face.append(...wispFace.map(build));
    return face;
  };
  if (config.avatarImage) {
    box.append(picture(config.avatarImage, drawn));
    return box;
  }
  box.append(drawn());
  return box;
}
