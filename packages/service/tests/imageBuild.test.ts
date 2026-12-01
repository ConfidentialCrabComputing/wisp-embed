import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { imageBuild } from "../scripts/imageBuild.js";

const repository = "confidentialcrabcomputing/wisp-embed";
const revision = "ab".repeat(20);
const runURL =
  "https://github.com/ConfidentialCrabComputing/wisp-embed/actions/runs/1";

function digestOf(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

function registry(
  labels: Record<string, string> | undefined,
  tamper = false,
): { fetchFn: typeof fetch; digest: string } {
  const config: { Labels?: Record<string, string> } = {};
  if (labels !== undefined) {
    config.Labels = labels;
  }
  const configText = JSON.stringify({ config });
  const configDigest = digestOf(configText);
  const manifestText = JSON.stringify({ config: { digest: configDigest } });
  const digest = digestOf(manifestText);
  let servedManifest = manifestText;
  if (tamper) {
    servedManifest = `${manifestText} `;
  }
  const served = new Map([
    [`/v2/${repository}/manifests/${digest}`, servedManifest],
    [`/v2/${repository}/blobs/${configDigest}`, configText],
  ]);
  const fetchFn = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.hostname === "auth.docker.io") {
      return new Response(JSON.stringify({ token: "token" }));
    }
    const body = served.get(url.pathname);
    if (body === undefined) {
      return new Response("not found", { status: 404 });
    }
    return new Response(body);
  }) as typeof fetch;
  return { fetchFn, digest };
}

test("the build of an image is its revision and build run, read from the labels of its digest", async () => {
  const { fetchFn, digest } = registry({
    "org.opencontainers.image.revision": revision,
    "wisp.build.run": runURL,
  });
  expect(await imageBuild(repository, digest, fetchFn)).toEqual({
    revision,
    runURL,
  });
});

test("an image whose registry answer does not match the digest is refused", async () => {
  const { fetchFn, digest } = registry(
    { "org.opencontainers.image.revision": revision, "wisp.build.run": runURL },
    true,
  );
  await expect(imageBuild(repository, digest, fetchFn)).rejects.toThrow(
    "registry answered",
  );
});

test("an image without the build labels is refused", async () => {
  const { fetchFn, digest } = registry({
    "org.opencontainers.image.revision": revision,
  });
  await expect(imageBuild(repository, digest, fetchFn)).rejects.toThrow(
    "lacks the org.opencontainers.image.revision and wisp.build.run labels",
  );
});
