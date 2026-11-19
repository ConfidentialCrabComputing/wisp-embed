import type { EntryContext, ImageContext, TitleContext } from "./entryCodec.js";
import { lengthPrefixed } from "./rootKey.js";
import { formatVersion } from "./sealedBox.js";

const recordLabel = "wisp-embed/stored-record/v1";

type RecordPurpose = "conversationEntry" | "conversationTitle" | "contextualUpdate" | "historyStart" | "conversationImage" | "assistantDocument" | "organizationName" | "apiKeyName";

function associatedData(purpose: RecordPurpose, identity: (string | Buffer)[]): Buffer {
  return lengthPrefixed([recordLabel, Buffer.from([formatVersion]), purpose, ...identity]);
}

export function entryData(context: EntryContext): Buffer {
  return associatedData("conversationEntry", [context.organizationID, context.assistantID, context.endUserHash, context.conversationID, String(context.sequence)]);
}

export function titleData(context: TitleContext): Buffer {
  return associatedData("conversationTitle", [context.organizationID, context.assistantID, context.endUserHash, context.conversationID]);
}

export function contextualUpdateData(context: EntryContext): Buffer {
  return associatedData("contextualUpdate", [context.organizationID, context.assistantID, context.endUserHash, context.conversationID, String(context.sequence)]);
}

export function imageData(context: ImageContext): Buffer {
  return associatedData("conversationImage", [context.organizationID, context.assistantID, context.endUserHash, context.conversationID, String(context.sequence), String(context.position)]);
}

export function historyStartData(context: TitleContext): Buffer {
  return associatedData("historyStart", [context.organizationID, context.assistantID, context.endUserHash, context.conversationID]);
}

export function assistantDocumentData(organizationID: string, assistantID: string): Buffer {
  return associatedData("assistantDocument", [organizationID, assistantID]);
}

export function organizationNameData(organizationID: string): Buffer {
  return associatedData("organizationName", [organizationID]);
}

export function apiKeyNameData(organizationID: string, keyID: string): Buffer {
  return associatedData("apiKeyName", [organizationID, keyID]);
}
