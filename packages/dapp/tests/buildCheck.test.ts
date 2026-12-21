import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildProblems, readBuild } from "../scripts/buildCheck.js";

describe("readBuild", () => {
  it("reads every file of the build, in subdirectories too", async () => {
    const directory = await mkdtemp(join(tmpdir(), "wisp-dapp-build-"));
    await mkdir(join(directory, "assets"));
    await writeFile(join(directory, "index.html"), "<html>");
    await writeFile(join(directory, "assets", "app.js"), "run()");
    const files = await readBuild(directory);
    await rm(directory, { recursive: true });
    expect(files.map((file) => [file.path.slice(directory.length), file.text]).sort()).toEqual([
      ["/assets/app.js", "run()"],
      ["/index.html", "<html>"],
    ]);
  });
});

describe("buildProblems", () => {
  it("accepts the browser Session Token route and the Conversation routes", () => {
    expect(buildProblems([{ path: "assets/app.js", text: 'fetch(`${u}/v1/assistants/${a}/browser-session-tokens`); fetch("/v1/assistants/x/conversations")' }])).toEqual([]);
    expect(buildProblems([{ path: "assets/app.js", text: "fetch(`/v1/assistants/${encodeURIComponent(a)}/capabilities`)" }])).toEqual([]);
    expect(buildProblems([{ path: "assets/runtimeconfig.json", text: "{}" }, { path: "tsconfig.json", text: "{}" }])).toEqual([]);
  });

  it("names an API key, a token route, an Organization route and a bundled config.json", () => {
    const problems = buildProblems([
      { path: "a.js", text: 'const k = "wek_Zq3-x_Pt9LmNa0bQrS7uVw_secretpart"' },
      { path: "b.js", text: 'fetch("/api/session-token")' },
      { path: "c.js", text: 'fetch(`/v1/assistants/${a}/session-tokens`)' },
      { path: "d.js", text: 'fetch("/v1/api-keys")' },
      { path: "e.js", text: 'fetch("/v1/operator/organizations")' },
      { path: "f.js", text: "process.env.EMBED_API_KEY" },
      { path: "g.js", text: 'fetch("/v1/organization"); fetch("/v1/usage-groups/limit")' },
      { path: "h.js", text: 'fetch(`/v1/assistants/${a}/public-access`)' },
      { path: "i.js", text: 'fetch("/v1/models")' },
      { path: "j.js", text: 'fetch("/v1/assistants", { method: "POST" })' },
      { path: "k.js", text: "fetch(`/v1/assistants/${encodeURIComponent(a)}`, { method: \"PUT\" })" },
      { path: "config.json", text: "{}" },
    ]);
    expect(problems).toEqual([
      "a.js holds an API key",
      "b.js holds a Session Token route of a backend",
      "c.js holds the Session Token route that needs an API key",
      "d.js holds the API key route of an Organization",
      "e.js holds an Operator route",
      "f.js holds an API key setting",
      "g.js holds an Organization route",
      "h.js holds an Organization route",
      "i.js holds an Organization route",
      "j.js holds an Assistant management route",
      "k.js holds an Assistant management route",
      "config.json is in the build; the static host writes it",
    ]);
  });
});
