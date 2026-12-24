import { activationPath, selfServicePath } from "@usewisp/embed-protocol/selfService";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EnrollmentKeyScreen } from "../src/enrollmentKeyScreen.js";
import type { ManagementAPI, WispOrganization } from "../src/managementAPI.js";
import { QuickSetup } from "../src/quickSetup.js";
import type { QuickSetupProps } from "../src/quickSetup.js";
import { RefreshProvider } from "../src/refresh.js";
import { deviceName, useSelfServiceOffer } from "../src/selfService.js";
import type { SignedConnection } from "../src/signedRequests.js";
import { ok, request } from "./connectHarness.js";
import { captureDownloads, downloadAll } from "./keyFileHarness.js";
import { connectionOf, jsonAnswer, keyID, sentBodies, sentPaths, wispOrganizationID } from "./signedFakes.js";
import type { InnerFetch } from "./signedFakes.js";
import { installWebAuthn, uninstallWebAuthn } from "./webAuthnHarness.js";

const organizationRequests = "/v1/organization-requests";
type Answers = Record<string, () => Response>;

const service = (changes: Answers = {}): InnerFetch => {
  const answers: Answers = {
    [organizationRequests]: () => jsonAnswer(201, { organizationID: wispOrganizationID, keyID }),
    "/v1/passkeys": () => jsonAnswer(201, { credentialID: "c" }),
    [activationPath]: () => jsonAnswer(200, { monthlyTokenLimit: 4_000_000 }),
    ...changes,
  };
  return vi.fn<typeof fetch>(async (url) => answers[new URL(String(url)).pathname]?.() ?? jsonAnswer(404, { error: "routeNotFound" }));
};

function open(inner: InnerFetch, changes: Partial<QuickSetupProps> = {}) {
  let opened = "";
  const props: QuickSetupProps = {
    connection: connectionOf(inner),
    monthlyTokenLimit: 4_000_000,
    connecting: request,
    memberUserID: "user_Noa",
    clerkOrganization: vi.fn(async () => "org_New"),
    openClerkOrganization: vi.fn(async (clerkOrganizationID: string) => {
      opened = clerkOrganizationID;
    }),
    getCredential: vi.fn(async (clerkOrganizationID: string) => {
      if (opened !== clerkOrganizationID) {
        throw new Error("Clerk gives a token for the open Organization only");
      }
      return "token";
    }),
    onStart: vi.fn(),
    onStarted: vi.fn(),
    onKeyFiles: vi.fn(),
    leave: vi.fn(),
    ...changes,
  };
  render(<QuickSetup {...props} />);
  return props;
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  installWebAuthn();
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  uninstallWebAuthn();
});

describe("the first setup", () => {
  it("makes the company, its key and its start with one press, and hands over the key in memory", async () => {
    const inner = service();
    const { onStarted, clerkOrganization, getCredential } = open(inner);
    press("Set up my shop");
    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
    expect(sentPaths(inner)).toEqual([organizationRequests, "/v1/passkeys", activationPath]);
    expect(clerkOrganization).toHaveBeenCalledWith("North Street");
    expect(getCredential).toHaveBeenCalledWith("org_New");
    expect(sentBodies(inner)[2]).toMatchObject({ organizationID: wispOrganizationID, clerkOrganizationID: "org_New", memberUserID: "user_Noa" });
    expect(onStarted).toHaveBeenCalledWith({ clerkOrganizationID: "org_New", signing: expect.objectContaining({ organizationID: wispOrganizationID }) as object });
    const [handed] = vi.mocked(onStarted).mock.calls[0] ?? [];
    expect(Object.keys(handed?.signing.signer ?? {})).not.toContain("pem");
    expect(JSON.stringify([sessionStorage, localStorage])).not.toMatch(/PRIVATE KEY/);
  });

  it("goes on from where it stopped, with the same company and the same keys", async () => {
    let refusals = 1;
    const inner = service({
      [activationPath]: () => {
        refusals -= 1;
        if (refusals >= 0) {
          return jsonAnswer(503, { error: "memberAuthUnavailable" });
        }
        return jsonAnswer(200, { monthlyTokenLimit: 1 });
      },
    });
    const { onStarted, clerkOrganization } = open(inner);
    press("Set up my shop");
    await screen.findByRole("alert");
    press("Try again");
    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
    expect(sentPaths(inner)).toEqual([organizationRequests, "/v1/passkeys", activationPath, activationPath]);
    expect(clerkOrganization).toHaveBeenCalledTimes(1);
  });

  it("keeps the company made at the sign-in when the name changes after a failure, and asks for it again at Wisp", async () => {
    const inner = service({ "/v1/passkeys": () => jsonAnswer(400, { error: "passkeyInvalid" }) });
    const { clerkOrganization } = open(inner);
    press("Set up my shop");
    await screen.findByRole("alert");
    fireEvent.change(screen.getByLabelText("The name of your company"), { target: { value: "Other name" } });
    press("Try again");
    await waitFor(() => expect(sentPaths(inner)).toHaveLength(4));
    const [first, , second] = sentBodies(inner);
    expect([first?.name, second?.name]).toEqual(["North Street", "Other name"]);
    expect(first?.enrollmentPublicKey).not.toBe(second?.enrollmentPublicKey);
    expect(clerkOrganization).toHaveBeenCalledTimes(1);
  });

  it("says in plain words that the device did not confirm, that a person has too many companies, or that too many start", async () => {
    uninstallWebAuthn();
    installWebAuthn();
    vi.spyOn(navigator.credentials, "create").mockRejectedValueOnce(new DOMException("cancelled", "NotAllowedError"));
    open(service());
    press("Set up my shop");
    expect((await screen.findByRole("alert")).textContent).toMatch(/Your device did not confirm\. Nothing is lost/);
    for (const [error, words] of [["tooManySelfServiceOrganizations", /already started 3 companies/], ["selfServiceBusy", /Try again in an hour/]] as const) {
      cleanup();
      open(service({ [activationPath]: () => jsonAnswer(429, { error }) }));
      press("Set up my shop");
      expect((await screen.findByRole("alert")).textContent).toMatch(words);
    }
  });

  it("keeps the name that was typed over a reload", () => {
    open(service());
    fireEvent.change(screen.getByLabelText("The name of your company"), { target: { value: "Fast Cameras" } });
    cleanup();
    open(service());
    expect(screen.getByLabelText<HTMLInputElement>("The name of your company").value).toBe("Fast Cameras");
  });

  it("asks for a name, and leads to key files on a browser without passkeys", async () => {
    const inner = service();
    open(inner, { connecting: undefined });
    press("Start");
    expect((await screen.findByRole("alert")).textContent).toBe("Write the name of your company or of your shop.");
    expect(inner).not.toHaveBeenCalled();
    cleanup();
    uninstallWebAuthn();
    const { onKeyFiles } = open(inner);
    press("Use key files");
    expect(onKeyFiles).toHaveBeenCalled();
  });
});

describe("the offer to start alone", () => {
  const read = async (answer: () => Response, isWanted = true) => {
    const inner = service({ [selfServicePath]: answer });
    const connection = connectionOf(inner);
    const { result } = renderHook(() => useSelfServiceOffer(connection, isWanted));
    return { inner, result };
  };

  it("is what the service says, and none when it refuses or does not answer", async () => {
    const offered = await read(() => jsonAnswer(200, { monthlyTokenLimit: 7 }));
    await waitFor(() => expect(offered.result.current).toEqual({ isReading: false, monthlyTokenLimit: 7 }));
    const off = await read(() => jsonAnswer(404, { error: "selfServiceOff" }));
    await waitFor(() => expect(off.result.current).toEqual({ isReading: false, monthlyTokenLimit: undefined }));
    const broken = await read(() => jsonAnswer(200, { limit: "many" }));
    await waitFor(() => expect(broken.result.current.isReading).toBe(false));
    expect(broken.result.current.monthlyTokenLimit).toBeUndefined();
  });

  it("is not read while nobody needs it", async () => {
    const { inner } = await read(() => jsonAnswer(200, { monthlyTokenLimit: 7 }), false);
    await act(async () => undefined);
    expect(inner).not.toHaveBeenCalled();
  });
});

it("names the device that holds the key", () => {
  expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 20_0 like Mac OS X)")).toBe("iPhone");
  expect(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("Mac");
  expect(deviceName("something else")).toBe("This device");
});

describe("the page of the key", () => {
  const own: WispOrganization = { organizationID: wispOrganizationID, name: "North Street", monthlyTokenLimit: 4_000_000, hasRecoveryKey: false, hasPasskeys: true, selfService: true, passkeyOwned: true, limitRequestedAt: null };
  const passkey = { credentialID: "c", name: "Mac", backedUp: false, createdAt: "2026-12-24T10:00:00.000Z", lastUsedAt: null };

  function show(inner: InnerFetch, organization = own, backedUp = false) {
    let current = organization;
    const api = { requestHigherLimit: vi.fn(async () => {
      current = { ...current, limitRequestedAt: "2026-12-24T12:00:00.000Z" };
      return ok(undefined);
    }) } as unknown as Pick<ManagementAPI, "requestHigherLimit">;
    const connection: SignedConnection = { ...connectionOf(inner), readOrganization: async () => ok(current), listPasskeys: async () => ok([{ ...passkey, backedUp }]) };
    render(<RefreshProvider><EnrollmentKeyScreen connection={connection} api={api} /></RefreshProvider>);
    return { api, change: (next: Partial<WispOrganization>) => { current = { ...current, ...next }; } };
  }

  it("warns when the key is on one device only, and asks for a higher limit once", async () => {
    show(service());
    expect(await screen.findByRole("heading", { name: "Your key is on one device only" })).toBeTruthy();
    press("Ask for more");
    expect(await screen.findByText(/You asked for more on 24 Dec/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask for more" })).toBeNull();
    cleanup();
    show(service(), own, true);
    await screen.findByRole("heading", { name: "Your key" });
    expect(screen.queryByRole("heading", { name: "Your key is on one device only" })).toBeNull();
  });

  it("makes no file on a device without the key, and says where to go", async () => {
    show(service());
    fireEvent.click(await screen.findByRole("button", { name: "Take them" }));
    vi.spyOn(navigator.credentials, "get").mockRejectedValueOnce(new DOMException("", "NotAllowedError"));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Make my two key files" }));
    expect((await dialog.findByRole("alert")).textContent).toMatch(/This device does not have the key of this company.*Nothing changed/);
    expect(dialog.queryByRole("button", { name: "Use these keys from now on" })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Make my two key files" }));
    expect(await dialog.findByRole("button", { name: "Use these keys from now on" })).toBeTruthy();
    expect(dialog.queryByRole("alert")).toBeNull();
  });

  it("makes no file with the key of another company", async () => {
    installWebAuthn({ userHandle: Buffer.from("another-company").toString("base64url") });
    show(service());
    fireEvent.click(await screen.findByRole("button", { name: "Take them" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Make my two key files" }));
    expect((await dialog.findByRole("alert")).textContent).toMatch(/This device does not have the key of this company/);
  });

  it("gives the two key files first, and asks the service only once both are saved", async () => {
    captureDownloads();
    const inner = service({ "/v1/key-takeovers": () => jsonAnswer(204) });
    const { change } = show(inner);
    fireEvent.click(await screen.findByRole("button", { name: "Take them" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Make my two key files" }));
    const use = await dialog.findByRole<HTMLButtonElement>("button", { name: "Use these keys from now on" });
    expect(use.disabled).toBe(true);
    await downloadAll(dialog, ["enrollment-key.pem", "recovery-key.pem"]);
    fireEvent.click(dialog.getByLabelText("I saved both files"));
    expect(inner).not.toHaveBeenCalled();
    change({ passkeyOwned: false, hasRecoveryKey: true });
    fireEvent.click(use);
    expect(await screen.findByRole("heading", { name: "Enrollment key", level: 1 })).toBeTruthy();
    expect(sentBodies(inner)[0]).toMatchObject({ organizationID: wispOrganizationID, passkey: expect.any(Object) as object });
    expect(screen.getByRole("status").textContent).toMatch(/Your company now uses your own two key files/);
    expect(screen.getByText(/Wisp raises it by hand/)).toBeTruthy();
  });
});
