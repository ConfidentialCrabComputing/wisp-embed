import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig, parseConfig } from "../src/config.js";

const assistantID = "6f1c2b9e-3a4d-4e5f-8a7b-9c0d1e2f3a4b";
const page = "https://dapp.example/";

describe("parseConfig", () => {
  it("keeps the public values and reads the wallet by default", () => {
    expect(parseConfig({ serviceURL: "https://embed.example/", assistantID }, page)).toEqual({ serviceURL: "https://embed.example", assistantID, portfolio: "wallet" });
    expect(parseConfig({ serviceURL: "https://embed.example", assistantID, portfolio: "fixtures" }, page).portfolio).toBe("fixtures");
  });

  it("refuses a value that is not an object, a missing or plain-http service URL and a bad Assistant ID", () => {
    expect(() => parseConfig(null, page)).toThrow("JSON object");
    expect(() => parseConfig({ assistantID }, page)).toThrow("serviceURL");
    expect(() => parseConfig({ serviceURL: "embed.example.com", assistantID }, page)).toThrow("absolute URL");
    expect(() => parseConfig({ serviceURL: "http://embed.example", assistantID }, page)).toThrow("https");
    expect(() => parseConfig({ serviceURL: "https://embed.example", assistantID: "x" }, page)).toThrow("assistantID");
    expect(() => parseConfig({ serviceURL: "https://embed.example", assistantID, portfolio: "chain" }, page)).toThrow("portfolio");
    for (const serviceURL of ["https://embed.example/embed", "https://embed.example/?x=1", "https://embed.example/#a"]) {
      expect(() => parseConfig({ serviceURL, assistantID }, page)).toThrow("no path");
    }
  });

  it("works in a browser without URL.canParse", () => {
    const canParse = URL.canParse;
    Reflect.deleteProperty(URL, "canParse");
    try {
      expect(parseConfig({ serviceURL: "https://embed.example", assistantID }, page).serviceURL).toBe("https://embed.example");
      expect(() => parseConfig({ serviceURL: "embed.example.com", assistantID }, page)).toThrow("absolute URL");
    } finally {
      URL.canParse = canParse;
    }
  });

  it("accepts http and verification off only on the loopback interface", () => {
    expect(parseConfig({ serviceURL: "http://127.0.0.1:4000", assistantID, verification: "off" }, "http://localhost:5000/")).toMatchObject({ serviceURL: "http://127.0.0.1:4000", verification: "off" });
    expect(() => parseConfig({ serviceURL: "https://embed.example", assistantID, verification: "off" }, "http://localhost:5000/")).toThrow("verification");
    expect(() => parseConfig({ serviceURL: "http://127.0.0.1:4000", assistantID, verification: "off" }, page)).toThrow("verification");
    expect(() => parseConfig({ serviceURL: "http://127.0.0.1:4000", assistantID, verification: "on" }, "http://localhost:5000/")).toThrow("verification");
  });
});

describe("loadConfig", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads config.json next to the page", async () => {
    const fetchConfig = vi.fn(async () => Response.json({ serviceURL: "https://embed.example", assistantID }));
    vi.stubGlobal("fetch", fetchConfig);
    expect(await loadConfig("https://dapp.example/app/index.html")).toMatchObject({ assistantID });
    expect(fetchConfig).toHaveBeenCalledWith(new URL("https://dapp.example/app/config.json"));
  });

  it("says when config.json is missing", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
    await expect(loadConfig(page)).rejects.toThrow("HTTP 404");
  });
});
