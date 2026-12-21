import type { Capabilities } from "@usewisp/embed-protocol/capabilities";
import { documentMediaTypes } from "@usewisp/embed-protocol/documentKind";
import { imageMediaTypes } from "@usewisp/embed-protocol/imageHeader";
import { realtimeLanguages } from "@usewisp/embed-protocol/realtimeDictation";
import { maxMessageBytes } from "@usewisp/embed-protocol/turn";
import type { Hono } from "hono";
import type pg from "pg";
import { requireSessionToken } from "./browserAccess.js";
import type { Catalogue } from "./catalogue.js";
import type { Environment, Http } from "./http.js";
import { imagesWithinBudget } from "./imageCheck.js";
import type { Keyring } from "./rootKey.js";

const capabilitiesRoute = "/v1/assistants/:assistantID/capabilities";

export function registerCapabilitiesRoute(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; sessionTokenKey: Buffer; keyring: Keyring; catalogue: Catalogue }): void {
  const { catalogue } = dependencies;
  app.get(capabilitiesRoute, requireSessionToken(http, dependencies), (context) => {
    const { model, limits, dictation, realtimeDictation } = context.get("admission").assistant.document;
    const readable = (catalogue.find(model) ?? catalogue.defaultModel)?.images === true;
    let maxImagesPerMessage = 0;
    if (readable) {
      maxImagesPerMessage = Math.min(limits.imagesPerMessage, imagesWithinBudget(limits.imageBytes));
    }
    const documents = { mediaTypes: [...documentMediaTypes], maxDocumentBytes: limits.documentBytes, maxDocumentsPerMessage: limits.documentsPerMessage };
    const body: Capabilities = { maxMessageBytes, images: { readable, mediaTypes: [...imageMediaTypes], maxImageBytes: limits.imageBytes, maxImagesPerMessage }, documents, dictation, cancellation: true };
    if (dictation && realtimeDictation) {
      body.realtimeDictation = true;
      body.realtimeLanguages = [...realtimeLanguages];
    }
    return http.reply(context, 200, body);
  });
}
