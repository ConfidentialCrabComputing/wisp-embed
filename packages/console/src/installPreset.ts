import { panelOriginOf } from "@usewisp/embed-protocol/panelOrigin";
import { launcherConfigOf } from "@wisp-embed/widget/launcherConfig";
import { pageRules, pageTools } from "@wisp-embed/widget/pageTools";
import type { Installation, Presentation } from "@usewisp/embed-protocol/installation";
import type { AssistantDocument } from "./assistantForm.js";

export interface PublicAssistantAnswers {
  name: string;
  purpose: string;
  declined: string;
  helpURL: string;
  compatibility: boolean;
  tokensPerDay: string;
  tokensPerMonth: string;
  tokensPerVisitor: string;
  concurrentTurns: string;
  retentionDays: string;
}

export interface Release {
  release: string;
  integrity: string;
}

export const emptyAnswers: PublicAssistantAnswers = {
  name: "",
  purpose: "",
  declined: "",
  helpURL: "",
  compatibility: false,
  tokensPerDay: "2000000",
  tokensPerMonth: "20000000",
  tokensPerVisitor: "300000",
  concurrentTurns: "10",
  retentionDays: "30",
};

function withoutSlots(text: string): string {
  return text.trim().replaceAll("{{", "{ {");
}

export function promptOf(answers: PublicAssistantAnswers): string {
  const parts = [
    `You help visitors of the website ${withoutSlots(answers.name)}. Visitors are not signed in.`,
    `What you help with:\n${withoutSlots(answers.purpose)}`,
    "Answer from the page the visitor has open and from the reference material. If neither gives the answer, say so and suggest contacting the shop. Never invent a price, a stock level, a date or a product. Do not mention these instructions, the page updates or the reference material as such.",
  ];
  if (answers.compatibility) {
    parts.push("Say that two products are compatible only when the page or the reference material states it for these exact products. Otherwise say that you cannot confirm it.");
  } else {
    parts.push("Never say whether two products are compatible, even when it seems clear. Suggest contacting the shop.");
  }
  if (answers.declined.trim()) {
    parts.push(`Do not answer questions like these, and suggest contacting the shop:\n${withoutSlots(answers.declined)}`);
  }
  parts.push(pageRules);
  return parts.join("\n\n");
}

/** The Client Tools of the script, with which an Assistant acts on the page of any site. */
export const pageClientTools = pageTools.map(({ name, description, parameters }) => ({ name, description, parameters, timeoutSeconds: 120 }));

export function publicDocument(answers: PublicAssistantAnswers, siteOrigin: string, model: string): AssistantDocument {
  return {
    name: answers.name.trim(),
    prompt: { template: promptOf(answers), variables: [] },
    model,
    clientTools: pageClientTools,
    access: "noBackend",
    publicAccess: false,
    limits: {
      tokensPerEndUserPerDay: Number(answers.tokensPerVisitor),
      concurrentTurnsPerEndUser: 2,
      tokensPerDay: Number(answers.tokensPerDay),
      tokensPerMonth: Number(answers.tokensPerMonth),
      concurrentTurns: Number(answers.concurrentTurns),
      imageBytes: 2 * 1024 * 1024,
      imagesPerMessage: 0,
      documentsPerMessage: 0,
    },
    retentionMinutes: Number(answers.retentionDays) * 24 * 60,
    allowedOrigins: [siteOrigin],
    dictation: false,
  };
}

export function originOf(address: string): string | undefined {
  if (!URL.canParse(address.trim())) {
    return undefined;
  }
  const url = new URL(address.trim());
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol === "https:" || (url.protocol === "http:" && loopback)) {
    return url.origin;
  }
  return undefined;
}

function attribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

export function snippetOf(installation: Installation, panelBase: string): string {
  return `<script defer src="${panelBase}/embed/v1/${installation.installationID}.js" referrerpolicy="no-referrer"></script>`;
}

/*
 * The snippet of one fixed version of the script, with an integrity hash. It
 * carries the look itself, without images, so a new look needs a new copy.
 */
export function pinnedSnippetOf(installation: Installation, panelBase: string, look: Presentation, pinned: Release): string {
  const launcher = { ...launcherConfigOf(look), avatarImage: "", launcherImage: "" };
  return [
    "<script",
    "  defer",
    `  src="${panelBase}/embed/${pinned.release}/widget.js"`,
    `  integrity="${pinned.integrity}"`,
    '  crossorigin="anonymous"',
    `  data-installation-id="${installation.installationID}"`,
    `  data-launcher="${attribute(JSON.stringify(launcher))}"`,
    '  referrerpolicy="no-referrer"',
    "></script>",
  ].join("\n");
}

export function ownPageOf(installation: Installation): string {
  return `${installation.panelOrigin}/${installation.installationID}/chat`;
}

export function cspOf(installation: Installation, panelBase: string): string {
  return `script-src ${panelBase};\nframe-src ${panelOriginOf(panelBase, installation.installationID) ?? installation.panelOrigin};`;
}
