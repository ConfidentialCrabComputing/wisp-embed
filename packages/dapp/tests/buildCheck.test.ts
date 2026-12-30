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
  it("accepts the browser routes of the SDK and strings that only contain /v1/", () => {
    const sdk = [
      "`/v1/handshake`",
      "`/v1/c/`",
      "`/v1/assistants/${encodeURIComponent(e)}/browser-session-tokens`",
      "`/v1/assistants/${encodeURIComponent(e)}/capabilities`",
      "`/v1/assistants/${encodeURIComponent(e)}/dictations`",
      "`/v1/assistants/${encodeURIComponent(e)}/realtime-dictations/${encodeURIComponent(t)}`",
      "`/v1/assistants/${encodeURIComponent(e)}/conversations`",
      "`/v1/assistants/${encodeURIComponent(e)}/conversations/${encodeURIComponent(t)}/turns`",
      "`/v1/assistants/${encodeURIComponent(e)}/conversations/${encodeURIComponent(t)}/contextual-updates`",
      "`/v1/assistants/${encodeURIComponent(e)}/conversations/${encodeURIComponent(t)}/documents/${encodeURIComponent(n)}`",
      "`/v1/assistants/${encodeURIComponent(e)}/conversations/${encodeURIComponent(t)}/images/${n}/${r}`",
      "`wisp-embed/channel/v1/kdf`",
    ].join(";");
    expect(buildProblems([{ path: "assets/app.js", text: sdk }])).toEqual([]);
    expect(buildProblems([{ path: "assets/runtimeconfig.json", text: "{}" }, { path: "tsconfig.json", text: "{}" }])).toEqual([]);
  });

  it("names an API key, a backend token route, every other service route and a bundled config.json", () => {
    const problems = buildProblems([
      { path: "a.js", text: 'const k = "wek_Zq3-x_Pt9LmNa0bQrS7uVw_secretpart"' },
      { path: "b.js", text: 'fetch("/api/session-token")' },
      { path: "c.js", text: "process.env.EMBED_API_KEY" },
      { path: "d.js", text: "fetch(`/v1/assistants/${a}/session-tokens`)" },
      { path: "e.js", text: 'fetch("/v1/passkeys"); fetch("/v1/passkeys")' },
      { path: "f.js", text: 'fetch(base + "/v1/assistants/" + encodeURIComponent(a), { method: "DELETE" })' },
      { path: "g.js", text: 'fetch("/v1/assistants/6f1c2b9e-3a4d-4e5f-8a7b-9c0d1e2f3a4b")' },
      { path: "h.js", text: "fetch(`/v1/assistants/${a}/public-access`)" },
      { path: "i.js", text: "fetch(`${config.serviceURL}/v1/organization`)" },
      { path: "config.json", text: "{}" },
    ]);
    expect(problems).toEqual([
      "a.js holds an API key",
      "b.js holds a Session Token route of a backend",
      "c.js holds an API key setting",
      "d.js holds /v1/assistants/${a}/session-tokens, which is not a browser route",
      "e.js holds /v1/passkeys, which is not a browser route",
      "f.js holds /v1/assistants/, which is not a browser route",
      "g.js holds /v1/assistants/6f1c2b9e-3a4d-4e5f-8a7b-9c0d1e2f3a4b, which is not a browser route",
      "h.js holds /v1/assistants/${a}/public-access, which is not a browser route",
      "i.js holds /v1/organization, which is not a browser route",
      "config.json is in the build; the static host writes it",
    ]);
  });
});
