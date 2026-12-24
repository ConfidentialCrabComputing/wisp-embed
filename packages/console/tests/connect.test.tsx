import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { packOf } from "@wisp-embed/connector/packs";
import { BackOffices } from "../src/backOffices.js";
import { connectAddress, parseConnectRequest, readSiteRequest, returnAddress } from "../src/connectRequest.js";
import { ConnectScreen } from "../src/connectScreen.js";
import type { ManagementAPI } from "../src/managementAPI.js";
import { RefreshProvider } from "../src/refresh.js";
import type { SignedConnection } from "../src/signedRequests.js";
import { assistantOf, connectedBefore, fakeAPI, formerKeyID, installationID, ok, openID, publicKey, request, siteContent, staffID } from "./connectHarness.js";
import type { Stored } from "./connectHarness.js";
import { generateEnrollmentKey } from "../src/enrollmentKeys.js";
import { cliKeyFile } from "./keyFileHarness.js";
import { installWebAuthn, uninstallWebAuthn } from "./webAuthnHarness.js";
import { answering, connectionOf, sentBody } from "./signedFakes.js";
import type { InnerFetch } from "./signedFakes.js";

const written = (changes: object) => new URL(connectAddress("https://console.example", { ...request, ...changes })).searchParams.get("request") ?? "";
const keyID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const registered = { keyID, assistantID: staffID, name: "North Street · shop.example", publicKey, createdAt: "2026-12-23T10:00:00.000Z", lastUsedAt: null };

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, "", "/connect");
  vi.stubGlobal("fetch", siteContent("products-1.md"));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a connect request", () => {
  it("is read back as written, leaves the address, and survives a sign-in in the same tab", () => {
    expect(parseConnectRequest(written({}))).toEqual(request);
    window.history.replaceState(null, "", `/connect?request=${written({})}`);
    expect(readSiteRequest()).toMatchObject({ kind: "connect", request });
    expect(window.location.search).toBe("");
    window.history.replaceState(null, "", "/");
    expect(readSiteRequest()).toMatchObject({ kind: "connect", request });
  });

  it("is refused when any address leaves the site, or when a part is wrong", () => {
    const wrong = [
      { returnURL: "https://evil.example/wp-admin/" },
      { returnURL: "javascript:alert(1)" },
      { contentURL: "https://evil.example/content" },
      { siteOrigin: "http://shop.example", returnURL: "http://shop.example/a", contentURL: "http://shop.example/b" },
      { siteOrigin: "https://shop.example/path" },
      { pack: "toString" },
      { publicKey: "short" },
      { state: "short" },
      { siteName: "" },
      { v: 2 },
      { helpURL: "javascript:alert(1)" },
    ];
    for (const changes of wrong) {
      expect(parseConnectRequest(written(changes)), JSON.stringify(changes)).toBeUndefined();
    }
    expect(parseConnectRequest("not base64 json")).toBeUndefined();
  });

  it("goes on without a color that is not one", () => {
    expect(parseConnectRequest(written({ accent: "red;background:url(x)" }))?.accent).toBeUndefined();
    expect(parseConnectRequest(written({ accent: "#ABCDEF" }))?.accent).toBe("#abcdef");
  });

  it("goes back with identifiers and the state", () => {
    const address = new URL(returnAddress(request, { installationID: "i", staffAssistantID: "a", keyID: "k", publicAssistantID: "p" }));
    expect(address.origin).toBe(request.siteOrigin);
    expect(Object.fromEntries(address.searchParams)).toEqual({ page: "wisp-embed", installationID: "i", staffAssistantID: "a", keyID: "k", publicAssistantID: "p", state: request.state });
  });
});

function open(initial: Partial<Stored> = {}, answer: InnerFetch = answering(201, registered)) {
  window.history.replaceState(null, "", `/connect?request=${written({})}`);
  const fake = fakeAPI(initial);
  const leave = vi.fn();
  const connection = { ...connectionOf(answer), readOrganization: fake.api.readOrganization } as unknown as SignedConnection;
  const show = () => render(<ConnectScreen api={fake.asAPI} connection={connection} navigate={() => undefined} leave={leave} />);
  show();
  return { ...fake, leave, show, service: answer };
}

const press = async (name: string) => {
  const button = await screen.findByRole<HTMLButtonElement>("button", { name });
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
};

async function chooseKeyFile() {
  await screen.findByText("Choose file");
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  fireEvent.change(input as HTMLInputElement, { target: { files: [cliKeyFile().file] } });
}

async function setUp(label = "Set up my shop") {
  await chooseKeyFile();
  await press(label);
}

describe("the Connect screen", () => {
  it("points to the extension when nothing asks to connect", () => {
    render(<ConnectScreen api={fakeAPI().asAPI} connection={undefined} navigate={() => undefined} />);
    expect(screen.getByText(/install the Wisp extension/)).toBeTruthy();
  });

  it("says on one page what the shop gets, whom it belongs to, and that visitors see nothing yet", async () => {
    open();
    expect(screen.getByRole("heading", { name: "Set up North Street" })).toBeTruthy();
    expect(screen.getByText("shop.example")).toBeTruthy();
    expect(screen.getAllByText(/It never sees an order or a client\./).length).toBeGreaterThan(0);
    expect(screen.getByText(/your orders: .*never the buyer’s name/)).toBeTruthy();
    expect(screen.getByText(/about 50 conversations a day and 500 a month/)).toBeTruthy();
    expect(await screen.findByText(/It will belong to Agency/)).toBeTruthy();
    expect(screen.getByText("Your visitors see nothing until you say so.")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Set up my shop" }).disabled).toBe(true);
    expect(document.body.textContent).not.toMatch(/token|knowledge base|enrollment key/i);
  });

  it("never promises more conversations than the whole Organization has", async () => {
    const { api } = open();
    cleanup();
    api.readOrganization.mockResolvedValue(ok({ organizationID: "o", name: "Small", monthlyTokenLimit: 4_000_000, hasRecoveryKey: false, hasPasskeys: false, selfService: true, passkeyOwned: false, limitRequestedAt: null }));
    render(<ConnectScreen api={api as unknown as ManagementAPI} connection={undefined} navigate={() => undefined} />);
    expect(await screen.findByText(/about 50 conversations a day and 100 a month/)).toBeTruthy();
  });

  it("has plain words for every tool of the WooCommerce pack", () => {
    open();
    const shown = [...document.querySelectorAll("section > div > ul > li")].map((line) => line.textContent);
    const tools = [...(packOf("woocommerce")?.public.tools ?? []), ...(packOf("woocommerce")?.staff.tools ?? [])];
    expect(shown.length).toBeGreaterThan(5);
    for (const tool of tools) {
      expect(shown, tool.name).not.toContain(tool.description.split(". ")[0]?.replace(/\.$/, ""));
    }
  });

  it("does everything with one press, signs exactly the key of the shop, and goes back", async () => {
    const { api, stored, leave, service } = open();
    await setUp();
    await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
    expect(stored.assistants.map(({ document: made }) => [made.access, made.publicAccess])).toEqual([["noBackend", true], ["endUser", undefined]]);
    expect(stored.looks["made-1"]?.published?.presentation).toMatchObject({ accent: "#7a1f3d", displayName: "North Street", helpURL: request.helpURL });
    expect(api.createInstallation).toHaveBeenCalledWith({ assistantID: "made-1", siteOrigin: "https://shop.example" });
    expect(sentBody(service)).toMatchObject({ assistantID: "made-2", name: "North Street · shop.example", publicKey });
    expect(leave).toHaveBeenCalledWith(returnAddress(request, { installationID: "made-3", staffAssistantID: "made-2", keyID, publicAssistantID: "made-1" }));
    expect(readSiteRequest()).toBeUndefined();
  });

  it("goes on after a failure and a reload without creating anything twice", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValueOnce(new Error("offline")).mockImplementation(siteContent("products-1.md")));
    const { api, show, leave } = open();
    await setUp();
    await screen.findByText(/could not read the public pages/);
    cleanup();
    show();
    await setUp();
    await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
    expect(api.createAssistant).toHaveBeenCalledTimes(2);
    expect(api.uploadFile).toHaveBeenCalledTimes(1);
  });

  it("finds an Assistant whose creation was not confirmed", async () => {
    const { api, leave } = open();
    const create = api.createAssistant.getMockImplementation();
    api.createAssistant.mockImplementationOnce(async (document) => {
      await create?.(document);
      return { kind: "unknown" };
    });
    await setUp();
    await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
    expect(api.createAssistant).toHaveBeenCalledTimes(2);
  });

  it("goes on when the key was registered but the answer was lost", async () => {
    const { stored, leave } = open({}, answering(409, { error: "backOfficeKeyInUse" }));
    stored.keys.push({ ...registered, assistantID: "made-2" });
    await setUp();
    await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
  });

  it("says which file to choose when the service refuses the key, and stays there with a way to try again", async () => {
    const { leave } = open({}, answering(401, { error: "unauthenticated" }));
    await setUp();
    expect((await screen.findByRole("alert")).textContent).toMatch(/enrollment-key\.pem, not the recovery file/);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(leave).not.toHaveBeenCalled();
  });

  it("asks a passkey instead of a file when the Organization has one, and says what to do when the device did not confirm", async () => {
    installWebAuthn({ refuse: true });
    const { api, leave } = open();
    cleanup();
    api.readOrganization.mockResolvedValue(ok({ organizationID: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "Agency", monthlyTokenLimit: 50_000_000, hasRecoveryKey: false, hasPasskeys: true, selfService: true, passkeyOwned: false, limitRequestedAt: null }));
    render(<ConnectScreen api={api as unknown as ManagementAPI} connection={{ ...connectionOf(answering(201, registered)), readOrganization: api.readOrganization }} navigate={() => undefined} leave={leave} />);
    expect(await screen.findByRole("button", { name: "Use my key file instead" })).toBeTruthy();
    expect(screen.queryByText("I cannot find my key file")).toBeNull();
    await press("Set up my shop");
    expect((await screen.findByRole("alert")).textContent).toMatch(/Your device did not confirm\. Your two assistants are ready/);
    expect(leave).not.toHaveBeenCalled();
    uninstallWebAuthn();
  });

  it("starts alone with the key of an Organization that was just made", async () => {
    const fake = fakeAPI();
    const leave = vi.fn();
    const connection = connectionOf(answering(201, registered));
    window.history.replaceState(null, "", `/connect?request=${written({})}`);
    render(<ConnectScreen api={fake.asAPI} connection={connection} navigate={() => undefined} leave={leave} owner={{ connection, organizationID: registered.keyID, signer: await generateEnrollmentKey() }} />);
    expect(screen.queryByRole("button", { name: "Set up my shop" })).toBeNull();
    await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
  });

  it("keeps the assistants of a shop that was connected before, after saying that their text is replaced", async () => {
    const { api, stored, leave } = open(connectedBefore());
    expect((await screen.findByRole("radio", { name: "Keep the assistants you have" })).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(/instructions will be replaced/)).toBeTruthy();
    expect(screen.getAllByText("Written by hand")).toHaveLength(2);
    stored.keys.push(registered);
    await setUp("Update my two assistants");
    await waitFor(() => expect(leave).toHaveBeenCalledWith(returnAddress(request, { installationID, staffAssistantID: staffID, keyID, publicAssistantID: openID })));
    expect(api.createAssistant).not.toHaveBeenCalled();
    expect(stored.keys.map((key) => key.keyID)).toEqual([keyID]);
    expect(api.revokeBackOfficeKey).toHaveBeenCalledWith(formerKeyID);
  });

  it("creates new assistants only when the Member chooses it", async () => {
    const { api, leave } = open(connectedBefore());
    fireEvent.click(await screen.findByRole("radio", { name: "Create new ones" }));
    expect(screen.queryByText(/instructions will be replaced/)).toBeNull();
    await setUp();
    await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
    expect(api.createAssistant).toHaveBeenCalledTimes(2);
    expect(api.replaceAssistant).not.toHaveBeenCalled();
  });

  it("does nothing with a request that the shop has forgotten, and says how to start again", async () => {
    const { api } = open();
    await chooseKeyFile();
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Set up my shop" });
    await waitFor(() => expect(button.disabled).toBe(false));
    vi.useFakeTimers({ now: Date.now() + 60 * 60 * 1000, toFake: ["Date"] });
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toMatch(/press Connect to Wisp again/);
    expect(api.createAssistant).not.toHaveBeenCalled();
  });

  it("goes back to the shop without an answer when cancelled", () => {
    const { leave } = open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel and go back" }));
    expect(leave).toHaveBeenCalledWith(`${request.returnURL}&wispNotice=cancelled`);
    expect(readSiteRequest()).toBeUndefined();
  });
});

describe("the connected back offices", () => {
  it("stay hidden while there is none, say their site, and revoke one after a question", async () => {
    const { api, asAPI } = fakeAPI({ assistants: [assistantOf(staffID, {})], keys: [{ ...registered, name: "North Street" }] });
    render(<RefreshProvider><BackOffices api={asAPI} /></RefreshProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Revoke North Street · shop.example" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(screen.queryByText("Connected back offices")).toBeNull());
    expect(api.revokeBackOfficeKey).toHaveBeenCalledWith(keyID);
  });

  it("do not repeat a site that the name already says", async () => {
    const api = { listBackOfficeKeys: async () => ok([registered]), listAssistants: async () => ok([assistantOf(staffID, {})]) } as unknown as ManagementAPI;
    render(<RefreshProvider><BackOffices api={api} /></RefreshProvider>);
    expect(await screen.findByText("North Street · shop.example")).toBeTruthy();
  });
});
