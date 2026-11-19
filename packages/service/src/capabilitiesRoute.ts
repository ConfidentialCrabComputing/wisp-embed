import type { Capabilities } from "@wisp-embed/protocol/capabilities";
import { imageMediaTypes } from "@wisp-embed/protocol/imageHeader";
import { maxMessageBytes } from "@wisp-embed/protocol/turn";
import type { Hono } from "hono";
import type pg from "pg";
import { preflight, requireSessionToken, varyOnOrigin } from "./browserAccess.js";
import type { Catalogue } from "./catalogue.js";
import type { Environment, Http } from "./http.js";
import type { Keyring } from "./rootKey.js";

const capabilitiesRoute = "/v1/assistants/:assistantID/capabilities";

export function registerCapabilitiesRoute(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; sessionTokenKey: Buffer; keyring: Keyring; catalogue: Catalogue }): void {
  const { catalogue } = dependencies;
  app.options(capabilitiesRoute, preflight(http, dependencies, capabilitiesRoute, ["GET"]));
  app.get(capabilitiesRoute, varyOnOrigin, requireSessionToken(http, dependencies, capabilitiesRoute), (context) => {
    const { model, limits } = context.get("admission").assistant.document;
    const readable = (catalogue.find(model) ?? catalogue.defaultModel).images;
    let maxImagesPerMessage = 0;
    if (readable) {
      maxImagesPerMessage = limits.imagesPerMessage;
    }
    const body: Capabilities = { maxMessageBytes, images: { readable, mediaTypes: [...imageMediaTypes], maxImageBytes: limits.imageBytes, maxImagesPerMessage } };
    return http.reply(context, capabilitiesRoute, 200, "completed", body);
  });
}
