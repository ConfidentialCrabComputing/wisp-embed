import {
  consoleLinkMessage,
  consoleLinkRequestSchema,
  memberDecisionMessage,
  memberDecisionRequestSchema,
  organizationRequestMessage,
  organizationRequestSchema,
} from "@usewisp/embed-protocol/onboarding";
import { describe, expect, it, vi } from "vitest";
import {
  generateAPIKeySecret,
  generateEnrollmentKey,
} from "../src/enrollmentKeys.js";
import {
  decideMember,
  linkConsole,
  requestOrganization,
} from "../src/signedRequests.js";
import {
  answering,
  connectionOf,
  keyID,
  requestIDOf,
  sentBody,
  sentPaths,
  signingFor,
  signs,
  wispOrganizationID,
} from "./signedFakes.js";

async function organizationValues() {
  const enrollment = await generateEnrollmentKey();
  const recovery = await generateEnrollmentKey();
  return {
    enrollment,
    recoveryPublicKey: recovery.publicKey,
    apiKeySecret: generateAPIKeySecret(),
    name: "Acme",
  };
}

describe("the Organization request from the browser", () => {
  it("signs the name, both public keys and the secret with the new enrollment key", async () => {
    const values = await organizationValues();
    const inner = answering(201, { organizationID: wispOrganizationID, keyID });
    const outcome = await requestOrganization(connectionOf(inner), values);
    expect(outcome).toEqual({
      kind: "ok",
      value: {
        organizationID: wispOrganizationID,
        keyID,
        apiKey: `wek_${keyID}_${values.apiKeySecret}`,
      },
    });
    expect(sentPaths(inner)).toEqual(["/v1/organization-requests"]);
    const sent = organizationRequestSchema.parse(sentBody(inner));
    expect(JSON.stringify(sentBody(inner))).not.toMatch(/PRIVATE KEY/);
    const message = (fields: typeof sent) =>
      organizationRequestMessage(requestIDOf(sent), sent.timestamp, fields);
    expect(signs(values.enrollment, message(sent), sent.signature)).toBe(true);
    expect(
      signs(
        values.enrollment,
        message({ ...sent, apiKeySecret: generateAPIKeySecret() }),
        sent.signature,
      ),
    ).toBe(false);
    expect(Math.abs(sent.timestamp - Date.now() / 1000)).toBeLessThan(5);
  });

  it("accepts the 200 of a retry the service recognized", async () => {
    const values = await organizationValues();
    const outcome = await requestOrganization(
      connectionOf(
        answering(200, { organizationID: wispOrganizationID, keyID }),
      ),
      values,
    );
    expect(outcome.kind).toBe("ok");
  });

  it("maps a refusal to its HTTP status and error code", async () => {
    const values = await organizationValues();
    expect(
      await requestOrganization(
        connectionOf(answering(429, { error: "tooManyOrganizationRequests" })),
        values,
      ),
    ).toEqual({
      kind: "refused",
      httpStatus: 429,
      error: "tooManyOrganizationRequests",
    });
    expect(
      await requestOrganization(connectionOf(answering(500)), values),
    ).toEqual({ kind: "refused", httpStatus: 500, error: "failed" });
  });

  it("reports an unexpected body or a lost answer as unknown", async () => {
    const values = await organizationValues();
    expect(
      await requestOrganization(
        connectionOf(answering(201, { organizationID: "x" })),
        values,
      ),
    ).toEqual({ kind: "unknown" });
    const lost = vi.fn<typeof fetch>(async () => {
      throw new TypeError("network");
    });
    expect(await requestOrganization(connectionOf(lost), values)).toEqual({
      kind: "unknown",
    });
  });

  it("maps a channel failure to a refusal with no HTTP status", async () => {
    const values = await organizationValues();
    const outcome = await requestOrganization(
      { serviceURL: "https://service.invalid", fetch: answering(500) },
      values,
    );
    expect(outcome.kind).toBe("refused");
    expect(outcome).toMatchObject({ httpStatus: 0 });
  });
});

describe("the signed Organization requests from the browser", () => {
  it("links the Console with a signature over the Clerk Organization and the Member", async () => {
    const inner = answering(204);
    const { signer, signing } = await signingFor(inner);
    const link = {
      clerkOrganizationID: "org_acme",
      memberUserID: "user_alice",
    };
    expect(await linkConsole(signing, link)).toEqual({
      kind: "ok",
      value: undefined,
    });
    expect(sentPaths(inner)).toEqual(["/v1/console-links"]);
    const sent = consoleLinkRequestSchema.options[0].parse(sentBody(inner));
    expect(sent.organizationID).toBe(wispOrganizationID);
    const message = (memberUserID: string) =>
      consoleLinkMessage(
        wispOrganizationID,
        requestIDOf(sent),
        sent.timestamp,
        {
          ...link,
          memberUserID,
        },
      );
    expect(signs(signer, message("user_alice"), sent.signature)).toBe(true);
    expect(signs(signer, message("user_wisp"), sent.signature)).toBe(false);
  });

  it("signs a Member decision with the decision itself", async () => {
    const inner = answering(204);
    const { signer, signing } = await signingFor(inner);
    await decideMember(signing, {
      memberUserID: "user_bob",
      decision: "remove",
    });
    expect(sentPaths(inner)).toEqual(["/v1/member-decisions"]);
    const sent = memberDecisionRequestSchema.options[0].parse(sentBody(inner));
    const message = (decision: "approve" | "remove") =>
      memberDecisionMessage(
        wispOrganizationID,
        requestIDOf(sent),
        sent.timestamp,
        {
          memberUserID: "user_bob",
          decision,
        },
      );
    expect(signs(signer, message("remove"), sent.signature)).toBe(true);
    expect(signs(signer, message("approve"), sent.signature)).toBe(false);
  });

  it("reports a Member decision refusal", async () => {
    const { signing } = await signingFor(
      answering(404, { error: "memberNotFound" }),
    );
    expect(
      await decideMember(signing, {
        memberUserID: "user_bob",
        decision: "approve",
      }),
    ).toEqual({ kind: "refused", httpStatus: 404, error: "memberNotFound" });
  });
});

