import type { Installation } from "@usewisp/embed-protocol/installation";
import type { Assistant } from "./assistantForm.js";
import { hostOf } from "./connectRequest.js";

export type SiteState = "live" | "preview" | "paused" | "off" | "blocked";

export const siteStateLabels: Record<SiteState, string> = { live: "Live", preview: "Team only", paused: "Paused", off: "Off", blocked: "Address not allowed" };

export function siteState(site: Installation, assistant: Assistant | undefined): SiteState {
  if (!site.active || !assistant) {
    return "off";
  }
  if (!assistant.document.allowedOrigins.includes(site.siteOrigin)) {
    return "blocked";
  }
  if (assistant.document.publicAccess !== true) {
    return "paused";
  }
  return "live";
}

export type NextStep = "addSite" | "publish" | "turnOn" | "enable" | "allow";

export interface InstallState {
  tone: "good" | "todo" | "bad";
  title: string;
  text: string;
  next?: NextStep;
  site?: Installation;
}

function placeOf(sites: Installation[]): string {
  const [first] = sites;
  if (sites.length === 1 && first) {
    return hostOf(first.siteOrigin);
  }
  return `${sites.length} sites`;
}

/**
 * Whether visitors get answers on a site, and else the one thing to do next.
 * The service shows an Assistant on a site only when the site is on and
 * allowed, the look is published and public access is on.
 */
export function installState(assistant: Assistant, sites: Installation[], isPublished: boolean, hidden: Set<string> = new Set()): InstallState {
  const [first] = sites;
  if (!first && assistant.document.publicAccess === true) {
    return { tone: "todo", next: "addSite", title: "Not on a site yet", text: "Only your own code can use it now. Add the address of a site below to get its script." };
  }
  if (!first) {
    return { tone: "todo", next: "addSite", title: "Not on a site yet", text: "Add the address of your site below. You then get one script to paste." };
  }
  const active = sites.filter((site) => site.active);
  if (active.length === 0) {
    return { tone: "todo", next: "enable", site: first, title: `Off on ${placeOf(sites)}`, text: "Visitors do not see it. Turn it on when you are ready." };
  }
  const allowed = active.filter((site) => siteState(site, assistant) !== "blocked");
  if (allowed.length === 0) {
    return { tone: "bad", next: "allow", site: active[0], title: `Blocked on ${placeOf(active)}`, text: "Its settings do not allow this address, so it cannot open there." };
  }
  if (!isPublished) {
    return { tone: "todo", next: "publish", title: "Publish its look first", text: "Visitors see nothing until you publish it in Appearance." };
  }
  if (assistant.document.publicAccess !== true) {
    return { tone: "todo", next: "turnOn", title: "Paused: it does not answer visitors", text: "Turn it on once you have checked what it says." };
  }
  const inPreview = allowed.filter((site) => hidden.has(site.siteOrigin));
  if (inPreview.length === allowed.length) {
    return { tone: "todo", title: `Only the team of ${placeOf(inPreview)} sees it`, text: "It is ready. Show it to visitors in WordPress, on the Wisp page of the shop." };
  }
  let text = "Visitors get answers on its pages.";
  if (allowed.length > 1) {
    text = `Visitors get answers on ${new Intl.ListFormat("en").format(allowed.map((site) => hostOf(site.siteOrigin)))}.`;
  }
  return { tone: "good", title: `Live on ${placeOf(allowed)}`, text };
}
