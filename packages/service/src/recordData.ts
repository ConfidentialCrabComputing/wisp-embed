import type { EntryContext, TitleContext } from "./entryCodec.js";
import { lengthPrefixed } from "./rootKey.js";
import { formatVersion } from "./sealedBox.js";

const recordLabel = "wisp-embed/stored-record/v1";

type RecordPurpose = "conversationEntry" | "conversationTitle" | "assistantDocument" | "organizationName" | "apiKeyName";

function associatedData(purpose: RecordPurpose, identity: (string | Buffer)[]): Buffer {
  return lengthPrefixed([recordLabel, Buffer.from([formatVersion]), purpose, ...identity]);
}

export function entryData(context: EntryContext): Buffer {
  return associatedData("conversationEntry", [context.organizationID, context.assistantID, context.endUserHash, context.conversationID, String(context.sequence)]);
}

export function titleData(context: TitleContext): Buffer {
  return associatedData("conversationTitle", [context.organizationID, context.assistantID, context.endUserHash, context.conversationID]);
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
