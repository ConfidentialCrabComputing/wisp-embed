import { randomBytes } from "node:crypto";
import { backOfficeKeyMessage, backOfficeKeysPath } from "@usewisp/embed-protocol/backOfficeKey";
import { enrollmentPath } from "@usewisp/embed-protocol/enrollment";
import { consoleLinkPath, organizationRequestPath } from "@usewisp/embed-protocol/onboarding";
import type { OrganizationRequestAnswer } from "@usewisp/embed-protocol/onboarding";
import { passkeysPath } from "@usewisp/embed-protocol/passkeys";
import { activationMessage, activationPath, keyTakeoverMessage, keyTakeoverPath, limitRequestPath, selfServicePath } from "@usewisp/embed-protocol/selfService";
import { enrollmentRotationPath } from "@usewisp/embed-protocol/keyApproval";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { maxActivationsPerHour, maxOrganizationsPerPerson } from "../../src/selfService.js";
import { call, createTestOrganization, operatorToken } from "../helpers/api.js";
import { signedFields, signedRequestLimits, signedRotation } from "../helpers/keyApproval.js";
import { consoleOrigin, memberAuthConfig, startMemberIssuer } from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import { signedEnrollment } from "../helpers/enrollment.js";
import { requestedValues, requestKeys, signedConsoleLink, signedOrganizationRequest } from "../helpers/onboarding.js";
import type { RequestKeys } from "../helpers/onboarding.js";
import { passkeySigned, registerTestPasskey, signedRegistration } from "../helpers/passkeys.js";
import { createSoftAuthenticator } from "../helpers/softAuthenticator.js";
import type { SoftAuthenticator } from "../helpers/softAuthenticator.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const selfServiceMonthlyTokens = 4_000_000;
const operatorsClerk = `org_Operators${randomBytes(6).toString("hex")}`;
const own = isolatedDatabase("wisp_embed_self_service");
const database = new pg.Pool({ connectionString: own.url, max: 2 });
let issuer: MemberIssuer;
let stack: Stack;

interface Requested {
  organizationID: string;
  keys: RequestKeys;
  passkey: SoftAuthenticator;
  clerkOrganizationID: string;
  person: string;
}

const drawn = (prefix: string) => `${prefix}_${randomBytes(10).toString("hex")}`;

beforeAll(async () => {
  await own.create();
  issuer = await startMemberIssuer();
  stack = await startStack({ databaseURL: own.url, selfServiceMonthlyTokens, memberAuth: { ...memberAuthConfig(issuer.jwksURL), operatorOrganizationID: operatorsClerk }, channelLimits: signedRequestLimits });
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
  await database.end();
  await own.drop();
});

async function forgetRecent(): Promise<void> {
  await database.query("UPDATE organizations SET approved_at = now() - interval '2 hours' WHERE activated_by IS NOT NULL");
}

async function requested({ person = drawn("user"), withPasskey = true } = {}): Promise<Requested> {
  const keys = requestKeys();
  const answer = await call<OrganizationRequestAnswer>(stack.service.url, "POST", organizationRequestPath, { body: signedOrganizationRequest(keys.enrollment.privateKey, requestedValues(keys)) });
  expect(answer.status).toBe(201);
  const { organizationID } = answer.body;
  const passkey = createSoftAuthenticator();
  if (withPasskey) {
    await registerTestPasskey(stack.service.url, { organizationID, enrollmentPrivateKey: keys.enrollment.privateKey }, passkey);
  }
  return { organizationID, keys, passkey, clerkOrganizationID: drawn("org"), person };
}

const tokenOf = ({ clerkOrganizationID, person }: Pick<Requested, "clerkOrganizationID" | "person">) => issuer.sign({ o: { id: clerkOrganizationID } }, { subject: person });

const activationBody = ({ organizationID, keys, clerkOrganizationID, person: memberUserID }: Requested) => ({
  ...signedFields(keys.enrollment.privateKey, { organizationID }, (signedID, requestID, timestamp) => activationMessage(signedID, requestID, timestamp, { clerkOrganizationID, memberUserID })),
  clerkOrganizationID,
  memberUserID,
});

async function activate(organization: Requested, token?: string, body: object = activationBody(organization)) {
  return call(stack.service.url, "POST", activationPath, { key: token ?? (await tokenOf(organization)), origin: consoleOrigin, body });
}

const asMember = async <T = Record<string, unknown>>(organization: Requested, method: string, path: string, body?: unknown) => call<T>(stack.service.url, method, path, { key: await tokenOf(organization), origin: consoleOrigin, body });

function takeover(organization: Requested, next = requestKeys()) {
  const publicKeys = { enrollmentPublicKey: next.enrollment.publicKey, recoveryPublicKey: next.recovery.publicKey };
  const signed = passkeySigned(organization.passkey, organization, (organizationID, requestID, timestamp) => keyTakeoverMessage(organizationID, requestID, timestamp, publicKeys));
  return call(stack.service.url, "POST", keyTakeoverPath, { body: { ...signed, ...publicKeys } });
}

it("starts an Organization at once with a small limit, one Member, and no API key", async () => {
  const offered = await call(stack.service.url, "GET", selfServicePath);
  expect(offered).toMatchObject({ status: 200, body: { monthlyTokenLimit: selfServiceMonthlyTokens } });
  const organization = await requested();
  expect(await activate(organization)).toMatchObject({ status: 200, body: { monthlyTokenLimit: selfServiceMonthlyTokens } });
  const read = await asMember(organization, "GET", "/v1/organization");
  expect(read).toMatchObject({ status: 200, body: { organizationID: organization.organizationID, monthlyTokenLimit: selfServiceMonthlyTokens, selfService: true, passkeyOwned: true, hasRecoveryKey: false, hasPasskeys: true, limitRequestedAt: null } });
  expect((await asMember(organization, "GET", "/v1/api-keys")).body).toEqual({ apiKeys: [] });
  expect((await asMember({ ...organization, person: drawn("user") }, "GET", "/v1/organization")).body).toEqual({ error: "memberPendingApproval" });
});

it("gives the same answer to the same person after a lost one, and refuses a request sent twice or another person", async () => {
  const organization = await requested();
  const body = activationBody(organization);
  expect((await activate(organization, undefined, body)).status).toBe(200);
  expect(await activate(organization, undefined, body)).toMatchObject({ status: 409, body: { error: "requestReplayed" } });
  expect((await activate(organization)).status).toBe(200);
  expect(await activate({ ...organization, person: drawn("user") })).toMatchObject({ status: 409, body: { error: "organizationAlreadyApproved" } });
});

it("needs a passkey, the signature of the new key, and the sign-in of the same Clerk Organization", async () => {
  expect(await activate(await requested({ withPasskey: false }))).toMatchObject({ status: 409, body: { error: "passkeyNeeded" } });
  const organization = await requested();
  const elsewhere = { clerkOrganizationID: drawn("org"), person: organization.person };
  const forged = activationBody({ ...organization, keys: requestKeys() });
  const swapped = { ...activationBody(organization), clerkOrganizationID: elsewhere.clerkOrganizationID };
  const outsider = await issuer.sign({ o: { id: organization.clerkOrganizationID } }, { foreignKey: true });
  const refused = [await activate(organization, ""), await activate(organization, outsider), await activate(organization, await tokenOf(elsewhere)), await activate(organization, undefined, forged), await activate(organization, await tokenOf(elsewhere), swapped), await activate(organization, await tokenOf({ ...organization, person: drawn("user") }))];
  expect(refused.map((answer) => answer.status)).toEqual([401, 401, 401, 401, 401, 401]);
  expect(await activate({ ...organization, clerkOrganizationID: operatorsClerk })).toMatchObject({ status: 409, body: { error: "operatorOrganization" } });
  expect((await asMember(organization, "GET", "/v1/organization")).body).toEqual({ error: "clerkOrganizationNotLinked" });
  expect((await activate(organization)).status).toBe(200);
});

it("refuses a Clerk Organization that is linked already and an Organization that an Operator approved", async () => {
  const first = await requested();
  expect((await activate(first)).status).toBe(200);
  const second = { ...(await requested()), clerkOrganizationID: first.clerkOrganizationID };
  expect(await activate(second)).toMatchObject({ status: 409, body: { error: "clerkOrganizationAlreadyLinked" } });
  const approved = await requested();
  expect((await call(stack.service.url, "POST", `/v1/operator/organizations/${approved.organizationID}/approval`, { operator: operatorToken, body: { monthlyTokenLimit: 9 } })).status).toBe(200);
  expect(await activate(approved)).toMatchObject({ status: 409, body: { error: "organizationAlreadyApproved" } });
});

it("stops one person at their limit, even all at once, until an Operator raises one of them", async () => {
  await forgetRecent();
  const person = drawn("user");
  const organizations: Requested[] = [];
  for (let index = 0; index <= maxOrganizationsPerPerson; index += 1) {
    organizations.push(await requested({ person }));
  }
  const answers = await Promise.all(organizations.map((organization) => activate(organization)));
  expect(answers.map((answer) => answer.status).sort()).toEqual([...Array<number>(maxOrganizationsPerPerson).fill(200), 429]);
  const left = organizations[answers.findIndex((answer) => answer.status === 429)] as Requested;
  const [raised] = organizations.filter((organization) => organization !== left);
  expect(await activate(left)).toMatchObject({ body: { error: "tooManySelfServiceOrganizations" } });
  await call(stack.service.url, "PUT", `/v1/operator/organizations/${raised?.organizationID}/monthly-token-limit`, { operator: operatorToken, body: { monthlyTokenLimit: 50_000_000 } });
  expect((await activate(left)).status).toBe(200);
});

it("stops everybody when too many Organizations started within an hour", async () => {
  const organization = await requested();
  await database.query("INSERT INTO organizations (organization_id, name, monthly_token_limit, approved_at, activated_by) SELECT gen_random_uuid(), '\\x00', 0, now(), decode(repeat('ab', 32), 'hex') FROM generate_series(1, $1)", [maxActivationsPerHour]);
  expect(await activate(organization)).toMatchObject({ status: 429, body: { error: "selfServiceBusy" } });
  await database.query("DELETE FROM organizations WHERE activated_by = decode(repeat('ab', 32), 'hex')");
  await forgetRecent();
  expect((await activate(organization)).status).toBe(200);
});

it("lets the passkey take the keys once, and then only sign everyday requests", async () => {
  const organization = await requested();
  await activate(organization);
  const next = requestKeys();
  expect((await takeover({ ...organization, passkey: createSoftAuthenticator() }, next)).status).toBe(401);
  expect((await takeover(organization, { ...next, recovery: next.enrollment })).status).toBe(400);
  expect((await takeover(organization, next)).status).toBe(204);
  expect((await takeover(organization, next)).status).toBe(204);
  expect(await takeover(organization)).toMatchObject({ status: 409, body: { error: "keysAlreadyHeld" } });
  expect((await asMember(organization, "GET", "/v1/organization")).body).toMatchObject({ passkeyOwned: false, hasRecoveryKey: true });
  const second = createSoftAuthenticator();
  const former = await call(stack.service.url, "POST", passkeysPath, { body: signedRegistration(organization.keys.enrollment.privateKey, second, organization.organizationID) });
  const accepted = await call(stack.service.url, "POST", passkeysPath, { body: signedRegistration(next.enrollment.privateKey, second, organization.organizationID) });
  expect([former.status, accepted.status]).toEqual([401, 201]);
});

it("refuses a key takeover in an Organization that has its keys", async () => {
  const approved = await createTestOrganization(stack.service.url, "Holds its keys");
  const passkey = createSoftAuthenticator();
  await registerTestPasskey(stack.service.url, approved, passkey);
  const holds = { organizationID: approved.organizationID, passkey } as Requested;
  expect(await takeover(holds)).toMatchObject({ status: 409, body: { error: "keysAlreadyHeld" } });
});

it("lets the first keys finish the setup of a shop for some minutes, and sign nothing else ever", async () => {
  const organization = await requested();
  await activate(organization);
  const { enrollment, recovery } = organization.keys;
  const replaced = { enrollmentPublicKey: requestKeys().enrollment.publicKey, revokeAllKeys: false };
  const link = { clerkOrganizationID: drawn("org"), memberUserID: drawn("user") };
  const former = [
    await call(stack.service.url, "POST", enrollmentPath, { body: signedEnrollment(enrollment.privateKey, organization) }),
    await call(stack.service.url, "POST", enrollmentRotationPath, { body: signedRotation(enrollment.privateKey, organization, { ...replaced, signer: "enrollment" }) }),
    await call(stack.service.url, "POST", enrollmentRotationPath, { body: signedRotation(recovery.privateKey, organization, { ...replaced, signer: "recovery" }) }),
    await call(stack.service.url, "POST", consoleLinkPath, { body: signedConsoleLink(enrollment.privateKey, organization, link) }),
    await call(stack.service.url, "POST", passkeysPath, { body: signedRegistration(enrollment.privateKey, createSoftAuthenticator(), organization.organizationID) }),
  ];
  expect(former.map((answer) => answer.status)).toEqual([401, 401, 401, 401, 401]);
  const connect = async () => {
    const office = { assistantID: crypto.randomUUID(), name: "Shop", publicKey: requestKeys().enrollment.publicKey };
    return call(stack.service.url, "POST", backOfficeKeysPath, { body: { ...signedFields(enrollment.privateKey, organization, (organizationID, requestID, timestamp) => backOfficeKeyMessage(organizationID, requestID, timestamp, office)), ...office } });
  };
  expect(await connect()).toMatchObject({ status: 404, body: { error: "assistantNotFound" } });
  await database.query("UPDATE organizations SET approved_at = now() - interval '16 minutes' WHERE organization_id = $1", [organization.organizationID]);
  expect((await connect()).status).toBe(401);
  expect((await activate(organization)).status).toBe(401);
});

it("tells the Operator who asks for more, and ends self-service when the limit is raised", async () => {
  const organization = await requested();
  await activate(organization);
  expect((await asMember(organization, "POST", limitRequestPath)).status).toBe(204);
  const listed = async () => {
    const answer = await call<{ organizations: { organizationID: string; selfService: boolean; limitRequestedAt: string | null }[] }>(stack.service.url, "GET", "/v1/operator/organizations", { operator: operatorToken });
    return answer.body.organizations.find((entry) => entry.organizationID === organization.organizationID);
  };
  const asked = await listed();
  expect(asked).toMatchObject({ selfService: true, limitRequestedAt: expect.any(String) as string });
  await asMember(organization, "POST", limitRequestPath);
  expect((await listed())?.limitRequestedAt).toBe(asked?.limitRequestedAt);
  await call(stack.service.url, "PUT", `/v1/operator/organizations/${organization.organizationID}/monthly-token-limit`, { operator: operatorToken, body: { monthlyTokenLimit: 50_000_000 } });
  expect(await listed()).toMatchObject({ selfService: false, limitRequestedAt: null });
  expect(await asMember(organization, "POST", limitRequestPath)).toMatchObject({ status: 409, body: { error: "limitSetByWisp" } });
  expect((await listed())?.limitRequestedAt).toBeNull();
});

it("does not exist without the setting", async () => {
  const plain = await startStack({ databaseURL: own.url, memberAuth: memberAuthConfig(issuer.jwksURL) });
  const organization = await requested();
  const answers = [await call(plain.service.url, "GET", selfServicePath), await call(plain.service.url, "POST", activationPath, { key: await tokenOf(organization), origin: consoleOrigin, body: activationBody(organization) })];
  await plain.close();
  expect(answers.map((answer) => [answer.status, answer.body.error])).toEqual([[404, "selfServiceOff"], [404, "selfServiceOff"]]);
});
