import {
  consoleLinkPath,
  consoleLinkRequestSchema,
  memberDecisionPath,
  memberDecisionRequestSchema,
  organizationRequestPath,
  organizationRequestSchema,
} from "@usewisp/embed-protocol/onboarding";
import type { Hono } from "hono";
import type pg from "pg";
import { decideMember, linkConsoleFor } from "./consoleLinks.js";
import type { AppContext, Environment, Http } from "./http.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { createHandshakeGate } from "./handshakeGate.js";
import { requestOrganization } from "./organizationRequests.js";
import type { OrganizationRequestAttempts } from "./organizationRequests.js";
import type { Keyring } from "./rootKey.js";
import { enrollmentPublicKeyField, isSignedRefusal } from "./signedRequests.js";
import type { SignedRefusal } from "./signedRequests.js";

function signedRefusal(
  http: Http,
  context: AppContext,
  outcome: SignedRefusal,
): Response {
  if (outcome === "requestReplayed") {
    return http.fail(context, 409, outcome);
  }
  if (outcome === "organizationPendingApproval") {
    return http.fail(context, 403, outcome);
  }
  return http.fail(context, 401, outcome);
}

export function registerOnboardingRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: {
    pool: pg.Pool;
    verifierKey: Buffer;
    keyring: Keyring;
    enrollmentBindingKey: Buffer;
    memberAuth: MemberAuthSettings | undefined;
    organizationRequestAttempts: OrganizationRequestAttempts;
  },
): void {
  const { pool, memberAuth } = dependencies;
  const attempts = createHandshakeGate({ ...dependencies.organizationRequestAttempts, now: Date.now });
  app.post(organizationRequestPath, http.limitBody(), async (context) => {
    const request = await http.readBody(context, organizationRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    const enrollment = enrollmentPublicKeyField.safeParse(
      request.enrollmentPublicKey,
    );
    const recovery = enrollmentPublicKeyField.safeParse(
      request.recoveryPublicKey,
    );
    if (!enrollment.success || !recovery.success) {
      return http.invalid(context, [
        {
          path: "enrollmentPublicKey",
          message: "Must be an Ed25519 public key",
        },
      ]);
    }
    if (enrollment.data.equals(recovery.data)) {
      return http.invalid(context, [
        {
          path: "recoveryPublicKey",
          message: "Must differ from the enrollment public key",
        },
      ]);
    }
    const outcome = await requestOrganization(pool, dependencies, request, {
      enrollment: enrollment.data,
      recovery: recovery.data,
    }, attempts);
    if (outcome === "unauthenticated" || outcome === "requestReplayed") {
      return signedRefusal(http, context, outcome);
    }
    if (outcome === "enrollmentKeyInUse") {
      return http.fail(context, 409, outcome);
    }
    if (outcome === "tooManyOrganizationRequests") {
      return http.fail(context, 429, outcome);
    }
    if (outcome.created) {
      return http.reply(context, 201, outcome.answer);
    }
    return http.reply(context, 200, outcome.answer);
  });
  app.post(consoleLinkPath, http.limitBody(), async (context) => {
    const request = await http.readBody(context, consoleLinkRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    if (!memberAuth) {
      return http.fail(context, 409, "memberAuthDisabled");
    }
    if (request.clerkOrganizationID === memberAuth.operatorOrganizationID) {
      return http.fail(context, 409, "operatorOrganization");
    }
    const outcome = await linkConsoleFor(
      pool,
      dependencies,
      memberAuth,
      request,
    );
    if (isSignedRefusal(outcome)) {
      return signedRefusal(http, context, outcome);
    }
    if (outcome === "clerkOrganizationAlreadyLinked") {
      return http.fail(context, 409, outcome);
    }
    return http.noContent(context);
  });
  app.post(memberDecisionPath, http.limitBody(), async (context) => {
    const request = await http.readBody(context, memberDecisionRequestSchema);
    if (request instanceof Response) {
      return request;
    }
    if (!memberAuth) {
      return http.fail(context, 409, "memberAuthDisabled");
    }
    const outcome = await decideMember(pool, dependencies, memberAuth, request);
    if (isSignedRefusal(outcome)) {
      return signedRefusal(http, context, outcome);
    }
    if (outcome === "clerkOrganizationNotLinked") {
      return http.fail(context, 409, outcome);
    }
    if (outcome === "memberNotFound") {
      return http.fail(context, 404, outcome);
    }
    return http.noContent(context);
  });
}
