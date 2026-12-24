import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyHouseStyle } from "@usewisp/embed-protocol/houseStyle";
import { defaultPresentation } from "@usewisp/embed-protocol/installation";
import type { Presentation } from "@usewisp/embed-protocol/installation";
import { publicAssistantOf, staffAssistantOf } from "@wisp-embed/connector/pack";
import { publicToolsOf } from "@wisp-embed/connector/pack";
import type { StarterPack } from "@wisp-embed/connector/pack";
import { packOf } from "@wisp-embed/connector/packs";
import { finishSite, keyNameFor, namesFor, prepareSite, rewrittenBy } from "../src/connectSteps.js";
import type { Made } from "../src/connectSteps.js";
import { readHouse } from "../src/houseLook.js";
import { findSite } from "../src/siteInstallations.js";
import { assistantOf, connectedBefore, fakeAPI, formerKeyID, installationID, installationOf, openID, request, siteContent, staffID } from "./connectHarness.js";

const pack = packOf("woocommerce") as StarterPack;

afterEach(() => vi.unstubAllGlobals());

async function prepareWith(fake: ReturnType<typeof fakeAPI>, keep: boolean, known: Made = {}) {
  const house = await readHouse(fake.asAPI);
  const found = await findSite(fake.asAPI, pack, request);
  let made = known;
  let kept = found.kept;
  if (!keep) {
    kept = undefined;
  }
  await prepareSite({ api: fake.asAPI, pack, request, model: "fake-model", kept, house }, known, (progress) => {
    made = progress;
  });
  return made;
}

describe("a site that was connected before", () => {
  it("keeps both Assistants, and gives them the prompt, the Client Tools and the public pages of now", async () => {
    vi.stubGlobal("fetch", siteContent("products-1.md", "delivery-12.md"));
    const fake = fakeAPI(connectedBefore());
    const made = await prepareWith(fake, true);
    expect(made).toMatchObject({ publicAssistantID: openID, staffAssistantID: staffID, installationID });
    expect(fake.api.createAssistant).not.toHaveBeenCalled();
    expect(fake.api.createInstallation).not.toHaveBeenCalled();
    const [open, staff] = fake.stored.assistants;
    expect(open?.document).toMatchObject({ name: "Kept public", publicAccess: true, model: "fake-model", limits: { tokensPerDay: 4_000_000 }, prompt: publicAssistantOf(pack, "North Street").prompt });
    expect(open?.document.clientTools.map((tool) => tool.name)).toEqual(publicToolsOf(pack).map((tool) => tool.name));
    expect(staff?.document.prompt).toEqual(staffAssistantOf(pack, "North Street").prompt);
    expect(fake.stored.looks[openID]?.published?.presentation.welcome).toBe("Our own words");
    const files = fake.stored.files[openID] ?? [];
    expect(files.map((file) => file.name).sort()).toEqual(["delivery-12.md", "opening hours.md", "products-1.md"]);
    expect(files.some((file) => file.fileID === "old-1")).toBe(false);
  });

  it("does not upload a page twice when it goes on after a failure", async () => {
    vi.stubGlobal("fetch", siteContent("products-1.md", "delivery-12.md"));
    const fake = fakeAPI(connectedBefore());
    fake.api.uploadFile.mockImplementationOnce(fake.api.uploadFile.getMockImplementation() as never).mockResolvedValueOnce({ kind: "unknown" } as never);
    const steps: Made[] = [];
    const found = await findSite(fake.asAPI, pack, request);
    const run = (known: Made) => prepareSite({ api: fake.asAPI, pack, request, model: "m", kept: found.kept, house: undefined }, known, (made) => steps.push(made));
    await expect(run({})).rejects.toThrow(/Try again/);
    await run(steps.at(-1) ?? {});
    expect((fake.stored.files[openID] ?? []).filter((file) => file.name === "products-1.md")).toHaveLength(1);
  });

  it("says which Assistants have other instructions than those of the extension", async () => {
    const before = connectedBefore();
    const [open, staff] = before.assistants ?? [];
    if (open) {
      open.document.prompt = publicAssistantOf(pack, "North Street").prompt;
    }
    const found = await findSite(fakeAPI(before).asAPI, pack, request);
    expect(found.kept && rewrittenBy(pack, request, found.kept).map((assistant) => assistant.assistantID)).toEqual([staff?.assistantID]);
  });

  it("takes the latest pair that visitors see, among several", async () => {
    const before = connectedBefore();
    const later = "2026-12-22T10:00:00.000Z";
    const [open, staff] = before.assistants ?? [];
    const pair = [assistantOf("later-open", { ...open?.document }, later), assistantOf("later-staff", { ...staff?.document }, later)];
    const fake = fakeAPI({ ...before, assistants: [...(before.assistants ?? []), ...pair], installations: [installationOf(), installationOf({ installationID: "later", assistantID: "later-open", createdAt: later })] });
    const { kept } = await findSite(fake.asAPI, pack, request);
    expect([kept?.open.assistantID, kept?.staff?.assistantID]).toEqual(["later-open", "later-staff"]);
  });

  it("offers nothing to keep when the site only has an Assistant that no extension made", async () => {
    const own = assistantOf(openID, { name: "By script", access: "noBackend", publicAccess: true, clientTools: [] });
    const found = await findSite(fakeAPI({ assistants: [own], installations: [installationOf()] }).asAPI, pack, request);
    expect(found.kept).toBeUndefined();
    expect(found.other?.document.name).toBe("By script");
  });

  it("creates two more with names that differ from the first ones when asked", async () => {
    vi.stubGlobal("fetch", siteContent());
    const fake = fakeAPI(connectedBefore());
    await prepareWith(fake, false);
    await prepareWith(fake, false);
    expect(fake.stored.assistants.map((assistant) => assistant.document.name)).toEqual([
      "Kept public",
      "Kept staff",
      "Shop assistant for visitors · shop.example",
      "Shop assistant for the team · shop.example",
      "Shop assistant for visitors · shop.example (2)",
      "Shop assistant for the team · shop.example (2)",
    ]);
    expect(fake.stored.assistants[2]?.document.publicAccess).toBe(false);
  });
});

it("keeps every name within what the service accepts", () => {
  const siteOrigin = `https://${"a".repeat(60)}.${"b".repeat(60)}.example`;
  const names = namesFor(pack, siteOrigin, []);
  expect(Math.max(names.open.length, names.staff.length)).toBeLessThanOrEqual(100);
  expect(keyNameFor({ siteName: "n".repeat(60), siteOrigin }).length).toBeLessThanOrEqual(80);
  expect(keyNameFor(request)).toBe("North Street · shop.example");
});

describe("the end of a connection", () => {
  const connected = { installationID, staffAssistantID: staffID, keyID: "new-key" };
  const newKey = { keyID: "new-key", assistantID: staffID, name: keyNameFor(request), publicKey: "new", createdAt: "2026-12-23T10:00:00.000Z", lastUsedAt: null };
  const finish = (fake: ReturnType<typeof fakeAPI>, shown = false, choice: "keep" | "new" = "keep") => finishSite(fake.asAPI, { ...request, shown }, { publicAssistantID: openID, choice }, connected);
  const pausedBefore = () => {
    const before = connectedBefore();
    const [open] = before.assistants ?? [];
    if (open) {
      open.document.publicAccess = false;
    }
    return before;
  };

  it("shows the Assistant again on a site that was disconnected, and revokes the former key only", async () => {
    const before = connectedBefore();
    const other = { ...newKey, keyID: "elsewhere", assistantID: "another-assistant" };
    const fake = fakeAPI({ ...before, installations: [installationOf({ active: false })], keys: [...(before.keys ?? []), newKey, other] });
    await finish(fake);
    expect(fake.stored.installations[0]?.active).toBe(true);
    expect(fake.stored.assistants[0]?.document.publicAccess).toBe(true);
    expect(fake.stored.keys.map((key) => key.keyID)).toEqual(["new-key", "elsewhere"]);
    await finish(fake);
    expect(fake.stored.keys).toHaveLength(2);
  });

  it("turns a paused Assistant on for the people of the shop, but never where visitors would notice", async () => {
    const alone = fakeAPI(pausedBefore());
    await finish(alone);
    expect(alone.stored.assistants[0]?.document.publicAccess).toBe(true);
    const seen = fakeAPI(pausedBefore());
    await finish(seen, true);
    expect(seen.api.setPublicAccess).not.toHaveBeenCalled();
    await finish(seen, true, "new");
    expect(seen.api.setPublicAccess).toHaveBeenCalledTimes(1);
    const elsewhere = fakeAPI({ ...pausedBefore(), installations: [installationOf(), installationOf({ installationID: "other", siteOrigin: "https://other.example" })] });
    await finish(elsewhere);
    expect(elsewhere.api.setPublicAccess).not.toHaveBeenCalled();
  });

  it("leaves the keys of other sites that share the staff Assistant", async () => {
    const before = connectedBefore();
    const [open, staff] = before.assistants ?? [];
    const shared = assistantOf(staffID, { ...staff?.document, allowedOrigins: [request.siteOrigin, "https://other.example"] });
    const former = { ...newKey, keyID: "former-of-this-site" };
    const fake = fakeAPI({ ...before, assistants: [open, shared].filter((entry) => entry !== undefined), keys: [...(before.keys ?? []), former, newKey] });
    await finish(fake);
    expect(fake.stored.keys.map((key) => key.keyID)).toEqual([formerKeyID, "new-key"]);
  });
});

describe("the House Style of whoever looks after the site", () => {
  const houseStyle = { ...emptyHouseStyle, visitorRules: "Never promise a date.", staffRules: "Be brief.", siteTokensPerMonth: 1_000_000, modelAssistantID: "model", siteColors: false };
  const look: Presentation = { ...defaultPresentation("Another shop"), welcome: "Their words", theme: "olive", accent: "#355c2f", font: "rounded" as Presentation["font"], format: "block", blockTarget: "#their-place", avatarImage: "data:image/png;base64,iVBORw0KGgo=" };
  const withModel = { houseStyle, looks: { model: { assistantID: "model", draft: look, published: null, updatedAt: null } } };

  it("adds its rules, its limit and the look of the model, never the words, the pictures or the places of that one", async () => {
    vi.stubGlobal("fetch", siteContent());
    const fake = fakeAPI(withModel);
    const made = await prepareWith(fake, false);
    const [open, staff] = fake.stored.assistants;
    expect(open?.document.prompt.template).toMatch(/## House rules\n.*\n\nNever promise a date\.$/);
    expect(staff?.document.prompt.template).toMatch(/Be brief\.$/);
    expect(open?.document.limits).toMatchObject({ tokensPerMonth: 1_000_000, tokensPerDay: 1_000_000, tokensPerEndUserPerDay: 300_000 });
    const shown = fake.stored.looks[made.publicAssistantID ?? ""]?.published?.presentation;
    expect(shown).toMatchObject({ theme: "olive", accent: "#355c2f", format: "bubble", blockTarget: "", avatarImage: "", displayName: "North Street" });
    expect(shown?.welcome).not.toContain("Their words");
  });

  it("takes the color of the shop when the sites keep theirs, and goes on without a model that is gone", async () => {
    vi.stubGlobal("fetch", siteContent());
    const colored = fakeAPI({ ...withModel, houseStyle: { ...houseStyle, siteColors: true } });
    const made = await prepareWith(colored, false);
    expect(colored.stored.looks[made.publicAssistantID ?? ""]?.published?.presentation).toMatchObject({ theme: "olive", accent: "#7a1f3d" });
    const gone = fakeAPI(withModel);
    gone.api.readAppearance.mockResolvedValueOnce({ kind: "refused", status: 404, error: "assistantNotFound" } as never);
    const other = await prepareWith(gone, false);
    expect(gone.stored.looks[other.publicAssistantID ?? ""]?.published?.presentation.theme).not.toBe("olive");
  });

  it("stops a setup when the House Style cannot be read, since the site would stay without it", async () => {
    const fake = fakeAPI(withModel);
    fake.api.readHouseStyle.mockResolvedValueOnce({ kind: "unknown" });
    await expect(readHouse(fake.asAPI)).rejects.toThrow(/Try again/);
    fake.api.readAppearance.mockResolvedValueOnce({ kind: "refused", status: 503, error: "busy" } as never);
    await expect(readHouse(fake.asAPI)).rejects.toThrow(/Try again|try again/);
  });

  it("does not take its own rules for words that somebody wrote", async () => {
    vi.stubGlobal("fetch", siteContent());
    const fake = fakeAPI({ ...connectedBefore(), houseStyle: { ...houseStyle, modelAssistantID: null } });
    await prepareWith(fake, true);
    const found = await findSite(fake.asAPI, pack, request);
    expect(found.kept?.open.document.prompt.template).toContain("Never promise a date.");
    expect(found.kept && rewrittenBy(pack, request, found.kept)).toEqual([]);
  });
});
