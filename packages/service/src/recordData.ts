import type { DocumentContext } from "./documentStore.js";
import type { EntryContext, ImageContext, TitleContext } from "./entryCodec.js";
import type { KnowledgeFileContext } from "./knowledgeStore.js";
import { lengthPrefixed } from "./rootKey.js";
import { formatVersion } from "./sealedBox.js";

const recordLabel = "wisp-embed/stored-record/v1";

type RecordPurpose = "conversationEntry" | "conversationTitle" | "contextualUpdate" | "historyStart" | "conversationImage" | "conversationDocument" | "assistantDocument" | "organizationName" | "apiKeyName" | "apiKeyCreator" | "approvedMember" | "passkeyName" | "appearance" | "backOfficeKeyName" | "installation" | "houseStyle" | KnowledgePurpose;

type KnowledgePurpose = "knowledgeFileMetadata" | "knowledgeFileContent" | "knowledgePassages" | "knowledgeVectors";

function associatedData(purpose: RecordPurpose, identity: (string | Buffer)[]): Buffer {
  return lengthPrefixed([recordLabel, Buffer.from([formatVersion]), purpose, ...identity]);
}

export function entryData(context: EntryContext): Buffer {
  return associatedData("conversationEntry", [context.organizationID, context.assistantID, context.holderHash, context.conversationID, String(context.sequence)]);
}

export function titleData(context: TitleContext): Buffer {
  return associatedData("conversationTitle", [context.organizationID, context.assistantID, context.holderHash, context.conversationID]);
}

export function contextualUpdateData(context: EntryContext): Buffer {
  return associatedData("contextualUpdate", [context.organizationID, context.assistantID, context.holderHash, context.conversationID, String(context.sequence)]);
}

export function imageData(context: ImageContext): Buffer {
  return associatedData("conversationImage", [context.organizationID, context.assistantID, context.holderHash, context.conversationID, String(context.sequence), String(context.position)]);
}

export function conversationDocumentData(context: DocumentContext): Buffer {
  return associatedData("conversationDocument", [context.organizationID, context.assistantID, context.holderHash, context.conversationID, context.documentID]);
}

export function historyStartData(context: TitleContext): Buffer {
  return associatedData("historyStart", [context.organizationID, context.assistantID, context.holderHash, context.conversationID]);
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

export function apiKeyCreatorData(organizationID: string, keyID: string): Buffer {
  return associatedData("apiKeyCreator", [organizationID, keyID]);
}

export function passkeyNameData(organizationID: string, credentialID: Buffer): Buffer {
  return associatedData("passkeyName", [organizationID, credentialID]);
}

export function appearanceData(organizationID: string, assistantID: string): Buffer {
  return associatedData("appearance", [organizationID, assistantID]);
}

export function installationData(organizationID: string, assistantID: string, installationID: string): Buffer {
  return associatedData("installation", [organizationID, assistantID, installationID]);
}

export function backOfficeKeyNameData(organizationID: string, keyID: string): Buffer {
  return associatedData("backOfficeKeyName", [organizationID, keyID]);
}

export function houseStyleData(organizationID: string): Buffer {
  return associatedData("houseStyle", [organizationID]);
}

export function approvedMemberData(organizationID: string, memberHash: Buffer): Buffer {
  return associatedData("approvedMember", [organizationID, memberHash]);
}

function knowledgeData(purpose: KnowledgePurpose, context: KnowledgeFileContext): Buffer {
  return associatedData(purpose, [context.organizationID, context.assistantID, context.fileID]);
}

export function knowledgeMetadataData(context: KnowledgeFileContext): Buffer {
  return knowledgeData("knowledgeFileMetadata", context);
}

export function knowledgeContentData(context: KnowledgeFileContext): Buffer {
  return knowledgeData("knowledgeFileContent", context);
}

export function knowledgePassagesData(context: KnowledgeFileContext): Buffer {
  return knowledgeData("knowledgePassages", context);
}

export function knowledgeVectorsData(context: KnowledgeFileContext): Buffer {
  return knowledgeData("knowledgeVectors", context);
}
