/**
 * The build that pushed an image, read from the image's own labels in the
 * registry. The Image workflow sets the labels when it builds the image, and
 * every registry answer is checked against the digest it was fetched by, so
 * the labels belong to the bytes the deploy runs.
 */
import { createHash } from "node:crypto";

export interface ImageBuild {
  revision: string;
  runURL: string;
}

type Fetch = typeof fetch;

const registryURL = "https://registry-1.docker.io/v2";
const tokenURL = "https://auth.docker.io/token";
const manifestTypes =
  "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json";
const revisionLabel = "org.opencontainers.image.revision";
const runLabel = "wisp.build.run";

async function registryResponse(
  fetchFn: Fetch,
  url: string,
  headers: Record<string, string>,
): Promise<Response> {
  const response = await fetchFn(url, {
    headers,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`registry ${url}: HTTP ${response.status}`);
  }
  return response;
}

async function fetchVerified(
  fetchFn: Fetch,
  url: string,
  headers: Record<string, string>,
  digest: string,
): Promise<string> {
  const text = await (await registryResponse(fetchFn, url, headers)).text();
  const actual = `sha256:${createHash("sha256").update(text).digest("hex")}`;
  if (actual !== digest) {
    throw new Error(`registry answered ${actual} for ${digest}`);
  }
  return text;
}

export async function imageBuild(
  repository: string,
  digest: string,
  fetchFn: Fetch = fetch,
): Promise<ImageBuild> {
  const scope = `repository:${repository}:pull`;
  const { token } = (await (
    await registryResponse(
      fetchFn,
      `${tokenURL}?service=registry.docker.io&scope=${scope}`,
      {},
    )
  ).json()) as { token: string };
  const headers = { authorization: `Bearer ${token}`, accept: manifestTypes };
  const manifest = JSON.parse(
    await fetchVerified(
      fetchFn,
      `${registryURL}/${repository}/manifests/${digest}`,
      headers,
      digest,
    ),
  ) as { config: { digest: string } };
  const config = JSON.parse(
    await fetchVerified(
      fetchFn,
      `${registryURL}/${repository}/blobs/${manifest.config.digest}`,
      headers,
      manifest.config.digest,
    ),
  ) as { config?: { Labels?: Record<string, string> } };
  const labels = config.config?.Labels ?? {};
  const revision = labels[revisionLabel];
  const runURL = labels[runLabel];
  if (
    revision === undefined ||
    !/^[0-9a-f]{40}$/.test(revision) ||
    runURL === undefined
  ) {
    throw new Error(
      `image ${digest} lacks the ${revisionLabel} and ${runLabel} labels: build it with the Image workflow`,
    );
  }
  return { revision, runURL };
}
