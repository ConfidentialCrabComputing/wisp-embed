import type { KnowledgeFile, KnowledgeUpload, Outcome } from "./managementAPI.js";
import { refusalMessage } from "./workspaceMessages.js";

export const maxFileBytes = 5 * 1024 * 1024;

export const acceptedFiles =
  ".txt,.md,.markdown,.html,.htm,text/plain,text/markdown,text/html";

const mediaTypes: Record<string, string> = {
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  html: "text/html",
  htm: "text/html",
};

export const unsupportedFormat =
  "It cannot read this format. Use a text (.txt), Markdown (.md, .markdown) or HTML (.html, .htm) file.";
export const fileTooLarge =
  "This file is larger than 5 MB. Use a smaller one, or split it.";
export const knowledgeBaseFull =
  "This Assistant is full: 50 MB and 1,000 files at most. Delete files before you add more.";
export const unreadableFile =
  "Your browser could not open this file. Choose it again.";
export const notUTF8 =
  "This file is not UTF-8 text. Save it as UTF-8, then add it again.";
export const uploadNotStored =
  "We could not confirm the upload, and the file is not in the list. Send it again.";
export const uploadUnresolved =
  "We could not confirm the upload, and the list could not be reloaded. Check again before you send it once more.";

export type PreparedUpload =
  | { kind: "ready"; upload: KnowledgeUpload }
  | { kind: "refused"; message: string };

function mediaTypeOf(file: File): string | undefined {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const byExtension = mediaTypes[extension];
  if (byExtension) {
    return byExtension;
  }
  if (Object.values(mediaTypes).includes(file.type)) {
    return file.type;
  }
  return undefined;
}

export async function prepareUpload(file: File): Promise<PreparedUpload> {
  const mediaType = mediaTypeOf(file);
  if (!mediaType) {
    return { kind: "refused", message: unsupportedFormat };
  }
  if (file.size > maxFileBytes) {
    return { kind: "refused", message: fileTooLarge };
  }
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    return { kind: "refused", message: unreadableFile };
  }
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { kind: "refused", message: notUTF8 };
  }
  return { kind: "ready", upload: { name: file.name, mediaType, content } };
}

const uploadRefusals: Record<string, string> = {
  unsupportedFormat,
  fileTooLarge,
  knowledgeBaseFull,
};

export function uploadRefusal(
  outcome: Exclude<Outcome<unknown>, { kind: "ok" } | { kind: "unknown" }>,
): string {
  if (outcome.kind === "invalid") {
    const reasons = outcome.issues.map((issue) => issue.message).join(" ");
    return `The service refused the file. ${reasons}`;
  }
  return uploadRefusals[outcome.error] ?? refusalMessage(outcome);
}

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} bytes`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function hasNoUsableText(file: KnowledgeFile): boolean {
  return file.state === "indexed" && file.passageCount === 0;
}
