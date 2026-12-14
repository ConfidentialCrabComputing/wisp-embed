import { createHmac, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import type { JWTPayload } from "jose";
import type { Queryable } from "./database.js";
import type { MemberPrincipal } from "./apiKeys.js";
import { isApprovedMember } from "./approvedMembers.js";
import { lengthPrefixed } from "./rootKey.js";

export interface MemberAuthSettings {
  issuer: string;
  audience: string;
  origins: ReadonlySet<string>;
  bindingKey: Buffer;
  jwks: ReturnType<typeof createRemoteJWKSet>;
  operatorOrganizationID: string | undefined;
}

export interface MemberAuthConfig {
  issuer: string;
  jwksURL: string;
  audience: string;
  origins: ReadonlySet<string>;
  operatorOrganizationID?: string;
}

export interface ConsoleIdentity {
  clerkOrganizationID: string;
  userID: string;
}

export type ConsoleTokenVerification = ConsoleIdentity | "unavailable" | undefined;

export type MemberRefusal = "clerkOrganizationNotLinked" | "organizationPendingApproval" | "memberPendingApproval";

export type MemberAuthentication = MemberPrincipal | "unavailable" | MemberRefusal | undefined;

export function createMemberAuthSettings(config: MemberAuthConfig, bindingKey: Buffer): MemberAuthSettings {
  return { issuer: config.issuer, audience: config.audience, origins: config.origins, bindingKey, jwks: createRemoteJWKSet(new URL(config.jwksURL), { cacheMaxAge: 60 * 60 * 1000 }), operatorOrganizationID: config.operatorOrganizationID };
}

export function organizationBinding(key: Buffer, issuer: string, clerkOrganizationID: string, organizationID: string): Buffer {
  const hmac = createHmac("sha256", key);
  hmac.update(lengthPrefixed([issuer, clerkOrganizationID, organizationID]));
  return hmac.digest();
}

export function bindingVerifies(settings: Pick<MemberAuthSettings, "issuer" | "bindingKey">, clerkOrganizationID: string, organizationID: string, binding: Buffer): boolean {
  const expected = organizationBinding(settings.bindingKey, settings.issuer, clerkOrganizationID, organizationID);
  return binding.length === expected.length && timingSafeEqual(binding, expected);
}

function isJWKSUnavailable(error: unknown): boolean {
  return error instanceof TypeError || error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid || (error instanceof errors.JOSEError && error.code === "ERR_JOSE_GENERIC");
}

function organizationID(claims: Record<string, unknown>): string | undefined {
  let value = claims.org_id;
  if (claims.o && typeof claims.o === "object" && "id" in claims.o) {
    value = claims.o.id;
  }
  if (typeof value === "string" && /^org_[A-Za-z0-9]+$/.test(value)) {
    return value;
  }
  return undefined;
}

/*
 * Clerk tokens are accepted only for the dedicated Console audience, from a
 * Console origin, and only when they name a Clerk Organization and a user.
 */
export async function verifyConsoleToken(settings: MemberAuthSettings | undefined, presented: string, origin: string | undefined): Promise<ConsoleTokenVerification> {
  if (!settings || !origin || !settings.origins.has(origin)) {
    return undefined;
  }
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(presented, settings.jwks, { issuer: settings.issuer, audience: settings.audience, algorithms: ["RS256"], clockTolerance: 5, maxTokenAge: "5m", requiredClaims: ["iat"] }));
  } catch (error) {
    if (isJWKSUnavailable(error)) {
      return "unavailable";
    }
    return undefined;
  }
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || typeof payload.sub !== "string" || payload.sub.length === 0 || (payload.act !== undefined && payload.act !== null)) {
    return undefined;
  }
  const clerkOrganizationID = organizationID(payload);
  if (!clerkOrganizationID || typeof payload.azp !== "string" || !settings.origins.has(payload.azp)) {
    return undefined;
  }
  return { clerkOrganizationID, userID: payload.sub };
}

/*
 * The database binding means a token for a Clerk Organization has no
 * authority until the holder of the enrollment key links that Organization
 * to an internal one. The Operators' Clerk Organization is never a Member. A
 * linked token works only for an approved Organization and a Member whom the
 * enrollment key approved. A valid token of a Clerk Organization that no
 * Organization links gets its own refusal, so the Console can offer the link.
 */
export async function authenticateMember(
  db: Queryable,
  settings: MemberAuthSettings | undefined,
  presented: string,
  origin: string | undefined,
): Promise<MemberAuthentication> {
  const identity = await verifyConsoleToken(settings, presented, origin);
  if (identity === "unavailable") {
    return identity;
  }
  if (!settings || !identity || identity.clerkOrganizationID === settings.operatorOrganizationID) {
    return undefined;
  }
  const { clerkOrganizationID } = identity;
  const { rows } = await db.query<{ organization_id: string; clerk_binding: Buffer; approved: boolean }>(
    "SELECT organization_id, clerk_binding, approved_at IS NOT NULL AS approved FROM organizations WHERE clerk_organization_id = $1",
    [clerkOrganizationID],
  );
  const row = rows[0];
  if (!row || !bindingVerifies(settings, clerkOrganizationID, row.organization_id, row.clerk_binding)) {
    return "clerkOrganizationNotLinked";
  }
  if (!row.approved) {
    return "organizationPendingApproval";
  }
  if (!(await isApprovedMember(db, settings, row.organization_id, identity.userID))) {
    return "memberPendingApproval";
  }
  return { credential: "member", organizationID: row.organization_id, assistantIDs: null, userID: identity.userID };
}
