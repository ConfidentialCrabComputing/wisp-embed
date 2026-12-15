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
  "This file format is not supported. Upload a text (.txt), Markdown (.md, .markdown) or HTML (.html, .htm) file.";
export const fileTooLarge =
  "This file is larger than 5 MB. Upload a smaller file.";
export const knowledgeBaseFull =
  "The Knowledge Base of this Assistant is full. Its files can contain at most 50 MB and 1,000 files together. Delete files before you upload more.";
export const unreadableFile =
  "The file could not be read. Select it again or select another file.";
export const notUTF8 =
  "The file is not UTF-8 text. Save it as UTF-8, then upload it again.";
export const uploadNotStored =
  "We could not confirm the upload, and the file is not in the list. Select Upload again to send the same file again.";
export const uploadUnresolved =
  "We could not confirm the upload, and the list could not be reloaded. Select Check again before you upload this file again.";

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

export function uploadedMessage(file: KnowledgeFile): string {
  if (hasNoUsableText(file)) {
    return `Uploaded ${file.name}, but the service found no usable text in it. The Assistant cannot use it.`;
  }
  if (file.state === "indexed") {
    return `Uploaded ${file.name}. The service has indexed it.`;
  }
  if (file.state === "failed") {
    return `Uploaded ${file.name}, but its indexing failed. Delete it, then upload a corrected file.`;
  }
  return `Uploaded ${file.name}. The service is indexing it.`;
}
