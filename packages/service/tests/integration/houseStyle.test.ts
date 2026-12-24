import { emptyHouseStyle, houseStylePath } from "@usewisp/embed-protocol/houseStyle";
import type { HouseStyle, StoredHouseStyle } from "@usewisp/embed-protocol/houseStyle";
import { appearancePath, defaultPresentation, installationsPath, publicInstallationPath } from "@usewisp/embed-protocol/installation";
import type { Appearance, Installation, PublicInstallation } from "@usewisp/embed-protocol/installation";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { call, createTestAssistant, createTestOrganization, publicDocument } from "../helpers/api.js";
import { databaseURL, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const site = "https://shop.example";
const agency: HouseStyle = { ...emptyHouseStyle, name: "Atelier Nord", address: "https://ateliernord.example", visitorRules: "Say vous.", siteTokensPerMonth: 5_000_000 };
let stack: Stack;

beforeAll(async () => {
  stack = await startStack({ panelBase: "http://localhost:4400" });
});

afterAll(() => stack.close());

const api = <T>(method: string, path: string, body?: unknown, key: string | undefined = stack.key) => call<T>(stack.service.url, method, path, { key, body });
const write = (houseStyle: HouseStyle, ifUpdatedAt: string | null, key?: string) => api<StoredHouseStyle>("PUT", houseStylePath, { houseStyle, ifUpdatedAt }, key);

it("is empty at first, is kept sealed, and is written only over the version that was read", async () => {
  expect((await api<StoredHouseStyle>("GET", houseStylePath)).body).toEqual({ houseStyle: emptyHouseStyle, updatedAt: null });
  const first = await write(agency, null);
  expect(first).toMatchObject({ status: 200, body: { houseStyle: agency } });
  expect(await write({ ...agency, name: "Other" }, null)).toMatchObject({ status: 409, body: { error: "houseStyleChanged" } });
  const second = await write({ ...agency, staffRules: "Be brief." }, first.body.updatedAt);
  expect(second.status).toBe(200);
  expect(await write(agency, first.body.updatedAt)).toMatchObject({ status: 409 });
  const database = new pg.Client({ connectionString: databaseURL });
  await database.connect();
  const { rows } = await database.query<{ document: Buffer }>("SELECT document FROM house_styles");
  await database.end();
  expect(rows.every((row) => !row.document.toString("latin1").includes("Atelier"))).toBe(true);
});

it("belongs to one Organization and refuses what it cannot use", async () => {
  const other = await createTestOrganization(stack.service.url, "Other");
  expect((await api<StoredHouseStyle>("GET", houseStylePath, undefined, other.apiKey.key)).body.updatedAt).toBeNull();
  const own = await createTestAssistant(stack.service.url, stack.key, publicDocument());
  const signedIn = await createTestAssistant(stack.service.url, stack.key);
  const wrong: Partial<HouseStyle>[] = [{ address: "javascript:alert(1)" }, { address: "http://plain.example" }, { name: "Two\nlines" }, { siteTokensPerMonth: 0 }, { modelAssistantID: signedIn.assistantID }];
  for (const changes of wrong) {
    expect((await write({ ...agency, ...changes }, null, other.apiKey.key)).status, JSON.stringify(changes)).toBe(400);
  }
  expect((await write({ ...agency, modelAssistantID: own.assistantID }, null, other.apiKey.key)).status).toBe(400);
  expect((await write(agency, "not-a-date", other.apiKey.key)).status).toBe(400);
  expect((await call(stack.service.url, "GET", houseStylePath)).status).toBe(401);
});

it("names who made the site to the panel as soon as it changes", async () => {
  const organization = await createTestOrganization(stack.service.url, "Agency");
  const { key } = organization.apiKey;
  const assistant = await createTestAssistant(stack.service.url, key, publicDocument({ allowedOrigins: [site] }));
  const drafted = await api<Appearance>("PUT", appearancePath(assistant.assistantID), { ifUpdatedAt: null, draft: defaultPresentation("Shop") }, key);
  await api("POST", `${appearancePath(assistant.assistantID)}/publish`, { ifUpdatedAt: drafted.body.updatedAt }, key);
  const installed = await api<Installation>("POST", installationsPath, { assistantID: assistant.assistantID, siteOrigin: site }, key);
  const shown = async () => (await call<PublicInstallation>(stack.service.url, "GET", publicInstallationPath(installed.body.installationID))).body.madeBy;
  expect(await shown()).toBeNull();
  await write(agency, null, key);
  expect(await shown()).toEqual({ name: "Atelier Nord", address: "https://ateliernord.example" });
});
