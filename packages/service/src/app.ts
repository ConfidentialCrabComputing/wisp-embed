import { Hono } from "hono";
import type pg from "pg";
import { registerAPIKeyRoutes } from "./apiKeyRoutes.js";
import { registerAssistantRoutes } from "./assistantRoutes.js";
import { registerCapabilitiesRoute } from "./capabilitiesRoute.js";
import { isolatedDocumentReader } from "./documentChild.js";
import type { DocumentReader } from "./documentChild.js";
import { createReadingQueue } from "./documentQueue.js";
import { registerDocumentRoutes } from "./documentRoutes.js";
import { registerConversationRoutes } from "./conversationRoutes.js";
import { registerErasureRoutes } from "./erasureRoutes.js";
import { createHttp } from "./http.js";
import type { Environment } from "./http.js";
import type { KnowledgeIndexer } from "./knowledgeIndexer.js";
import type { KnowledgeRetriever } from "./knowledgeRetrieval.js";
import { registerDictationRoute } from "./dictationRoute.js";
import type { RealtimeDictations } from "./realtimeDictations.js";
import { registerRealtimeDictationRoutes } from "./realtimeDictationRoutes.js";
import { registerEnrollmentRoutes } from "./enrollmentRoutes.js";
import type { TranscriptionSettings } from "./config.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import type { ServiceLogSink } from "./log.js";
import { registerKnowledgeRoutes } from "./knowledgeRoutes.js";
import type { Keyring } from "./rootKey.js";
import { StoredDataIntegrityError } from "./sealedBox.js";
import { registerModelRoutes } from "./modelRoutes.js";
import { registerOnboardingRoutes } from "./onboardingRoutes.js";
import type { PasskeySettings } from "./passkeyStore.js";
import { registerPasskeyRoutes } from "./passkeyRoutes.js";
import { registerOperatorRoutes } from "./operatorRoutes.js";
import { registerOrganizationRoute } from "./organizationRoute.js";
import type { OrganizationRequestAttempts } from "./organizationRequests.js";
import { registerSessionTokenRoutes } from "./sessionTokenRoutes.js";
import { registerCopilotRoutes } from "./copilotRoutes.js";
import type { CopilotSettings } from "./copilotRoutes.js";
import type { Catalogue } from "./catalogue.js";
import type { ProxySettings } from "./modelStream.js";
import { createRunningTurns } from "./runningTurns.js";
import { registerTurnRoute } from "./turnRoute.js";
import { registerUsageGroupRoutes } from "./usageGroupRoutes.js";
import { registerUsageRoutes } from "./usageRoutes.js";

export interface AppDependencies {
  pool: pg.Pool;
  verifierKey: Buffer;
  sessionTokenKey: Buffer;
  keyring: Keyring;
  enrollmentBindingKey: Buffer;
  operatorToken: string | undefined;
  catalogue: Catalogue;
  proxy: ProxySettings;
  turnMaxMs: number;
  knowledgeIndexer: Pick<KnowledgeIndexer, "enqueue">;
  knowledgeRetriever: KnowledgeRetriever;
  transcription: TranscriptionSettings;
  memberAuth: MemberAuthSettings | undefined;
  copilot?: CopilotSettings;
  passkeys: PasskeySettings | undefined;
  organizationRequestAttempts: OrganizationRequestAttempts;
  log: ServiceLogSink;
  readDocument?: DocumentReader;
  realtime: RealtimeDictations;
  readingConcurrency?: number;
}

export function createApp(dependencies: AppDependencies): Hono<Environment> {
  const app = new Hono<Environment>();
  const http = createHttp();
  const runningTurns = createRunningTurns();
  registerOperatorRoutes(app, http, dependencies);
  registerAssistantRoutes(app, http, dependencies);
  registerAPIKeyRoutes(app, http, dependencies);
  registerEnrollmentRoutes(app, http, dependencies);
  registerOnboardingRoutes(app, http, dependencies);
  registerPasskeyRoutes(app, http, dependencies);
  registerModelRoutes(app, http, dependencies);
  registerSessionTokenRoutes(app, http, dependencies);
  registerCopilotRoutes(app, http, dependencies);
  registerConversationRoutes(app, http, { ...dependencies, runningTurns });
  registerErasureRoutes(app, http, dependencies);
  registerTurnRoute(app, http, { ...dependencies, runningTurns });
  registerCapabilitiesRoute(app, http, dependencies);
  registerDocumentRoutes(app, http, { ...dependencies, readDocument: dependencies.readDocument ?? isolatedDocumentReader(), readingQueue: createReadingQueue(dependencies.readingConcurrency) });
  registerUsageRoutes(app, http, dependencies);
  registerUsageGroupRoutes(app, http, dependencies);
  registerOrganizationRoute(app, http, dependencies);
  registerKnowledgeRoutes(app, http, dependencies);
  registerDictationRoute(app, http, dependencies);
  registerRealtimeDictationRoutes(app, http, dependencies);
  app.notFound((context) => http.fail(context, 404, "routeNotFound"));
  app.onError((error, context) => {
    if (error instanceof StoredDataIntegrityError) {
      return http.fail(context, 500, "storedDataIntegrity");
    }
    return http.fail(context, 500, "internalError");
  });
  return app;
}
