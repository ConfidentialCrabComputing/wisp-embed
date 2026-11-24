import type { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { requireCredential } from "./authentication.js";
import { parseUUID } from "./fieldSchemas.js";
import type { AppContext, Environment, Http } from "./http.js";
import { assistantInScope, deleteFile, listFiles, uploadFile } from "./knowledgeFiles.js";
import type { KnowledgeIndexer } from "./knowledgeIndexer.js";
import type { Keyring } from "./rootKey.js";
import type { MemberAuthSettings } from "./memberTokens.js";

const knowledgeBaseRoute = "/v1/assistants/:assistantID/knowledge-base";
const fileRoute = `${knowledgeBaseRoute}/files/:fileID`;
const maxUploadBodyBytes = 16 * 1024 * 1024;

const uploadSchema = z.strictObject({ name: z.string(), mediaType: z.string(), content: z.string() });

export interface KnowledgeDependencies {
  pool: pg.Pool;
  verifierKey: Buffer;
  keyring: Keyring;
  knowledgeIndexer: Pick<KnowledgeIndexer, "enqueue">;
  memberAuth: MemberAuthSettings | undefined;
}

const refusals = { unsupportedFormat: 415, fileTooLarge: 413, knowledgeBaseFull: 409, assistantNotFound: 404 } as const;

const deletionRefusals = { assistantNotFound: "assistantNotFound", fileNotFound: "knowledgeFileNotFound" } as const;

export function registerKnowledgeRoutes(app: Hono<Environment>, http: Http, dependencies: KnowledgeDependencies): void {
  const { pool, keyring } = dependencies;
  const requireAccess = requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOrMember");
  const identifyFile = async (context: AppContext): Promise<{ assistantID: string; fileID: string } | Response> => {
    const assistantID = parseUUID(context.req.param("assistantID") ?? "");
    if (!assistantID || !(await assistantInScope(pool, context.get("principal"), assistantID))) {
      return http.fail(context, 404, "assistantNotFound");
    }
    const fileID = parseUUID(context.req.param("fileID") ?? "");
    if (!fileID) {
      return http.fail(context, 404, "knowledgeFileNotFound");
    }
    return { assistantID, fileID };
  };

  app.put(fileRoute, requireAccess, http.limitBody(maxUploadBodyBytes), async (context) => {
    const identified = await identifyFile(context);
    if (identified instanceof Response) {
      return identified;
    }
    const upload = await http.readBody(context, uploadSchema);
    if (upload instanceof Response) {
      return upload;
    }
    const principal = context.get("principal");
    const outcome = await uploadFile(pool, keyring, principal, identified.assistantID, identified.fileID, upload);
    if (outcome.kind === "created") {
      dependencies.knowledgeIndexer.enqueue({ organizationID: principal.organizationID, ...identified, uploadID: outcome.uploadID });
      return http.reply(context, 202, outcome.file);
    }
    if (outcome.kind === "existing") {
      return http.reply(context, 200, outcome.file);
    }
    if (outcome.kind === "invalid") {
      return http.invalid(context, [{ path: outcome.path, message: outcome.message }]);
    }
    return http.fail(context, refusals[outcome.kind], outcome.kind);
  });

  app.get(knowledgeBaseRoute, requireAccess, async (context) => {
    const assistantID = parseUUID(context.req.param("assistantID") ?? "");
    const listed = assistantID && (await listFiles(pool, keyring, context.get("principal"), assistantID));
    if (!listed) {
      return http.fail(context, 404, "assistantNotFound");
    }
    return http.reply(context, 200, listed);
  });

  app.delete(fileRoute, requireAccess, async (context) => {
    const identified = await identifyFile(context);
    if (identified instanceof Response) {
      return identified;
    }
    const deleted = await deleteFile(pool, context.get("principal"), identified.assistantID, identified.fileID);
    if (deleted !== "deleted") {
      return http.fail(context, 404, deletionRefusals[deleted]);
    }
    return http.noContent(context);
  });
}
