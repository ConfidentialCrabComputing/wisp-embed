/**
 * One production deploy of the Embed service, from the stop of the old image
 * to the new image answering.
 *
 *   tsx scripts/deploy.ts --image-digest sha256:<hex>
 *
 * It runs from the repository root in the Deploy workflow and reads its
 * secrets from the environment. Every run starts from the stop, so a failed
 * run is repeated as a whole, with the same image or another one.
 *
 * It only ever changes instances of the application in deploy/embed-app.json:
 * the list of instances comes from that application id, and `change` refuses
 * any instance that carries another one. It never creates an instance and
 * never sends a contract transaction: an unauthorized compose hash ends the
 * run after its release is published, with the transaction for the Safe.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { loadDcapVerifyQuote } from "@usewisp/attestation-schema";
import { keccak_256 } from "@noble/hashes/sha3";
import { encryptEnvVars } from "@phala/dstack-sdk/encrypt-env-vars";
import { verifyEnvEncryptPublicKeyLegacy } from "@phala/dstack-sdk/verify-env-encrypt-public-key";
import { embedPinsURL } from "../../sdk/src/embedPins.js";
import { capturePinSet, signPinSet } from "./embedPins.js";
import { imageBuild } from "./imageBuild.js";

const handshakeWaitMs = 30_000;
const pinsMarginMs = 120_000;
const image = "confidentialcrabcomputing/wisp-embed";
const envNames = ["DATABASE_URL", "OPERATOR_TOKEN", "PROXY_SERVICE_CREDENTIAL", "SILENT_MODE"];
const phalaURL = "https://cloud-api.phala.com/api/v1";
const kmsSlug = "kms-base-prod2";
const pccsURL = "https://pccs.phala.network/tdx/certification/v4";
const outDirectory = "deploy-out";

interface AppRecord { appId: string; kmsContract: string; createdAtBlock: number }
interface Cvm { vm_uuid: string; name: string; app_id: string; status: string; compose_hash: string; gateway: { base_domain: string } }
interface Manifest { docker_compose_file: string; allowed_envs: string[]; [key: string]: unknown }

const record = JSON.parse(readFileSync("deploy/embed-app.json", "utf8")) as AppRecord;
const appId = record.appId.replace(/^0x/, "").toLowerCase();
const rpcURL = process.env.BASE_RPC_URL ?? "https://base.gateway.tenderly.co";

function secret(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set`);
  }
  return value;
}

mkdirSync(outDirectory, { recursive: true });
const started = performance.now();
/** The run's trace: one line per event, with the run's own elapsed clock. */
function trace(event: string, detail: Record<string, unknown> = {}): number {
  const elapsedMs = Math.round(performance.now() - started);
  const line = JSON.stringify({ event, at: new Date().toISOString(), elapsedMs, ...detail });
  console.log(line);
  appendFileSync(`${outDirectory}/deploy-trace.jsonl`, `${line}\n`);
  return elapsedMs;
}

async function phala<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${phalaURL}${path}`, {
    method,
    headers: { "X-API-Key": secret("PHALA_CLOUD_API_KEY"), "X-Phala-Version": "2026-01-21", "content-type": "application/json" },
    // JSON.stringify leaves out a body that is undefined.
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Phala ${method} ${path}: HTTP ${response.status} ${text.slice(0, 500)}`);
  }
  return JSON.parse(text || "null") as T;
}

/** The only way this script changes an instance. */
async function change<T>(cvm: Cvm, method: string, suffix: string, body?: unknown): Promise<T> {
  if (cvm.app_id.toLowerCase() !== appId) {
    throw new Error(`refusing to change ${cvm.name}: it belongs to application ${cvm.app_id}`);
  }
  const answer = await phala<T>(method, `/cvms/${cvm.vm_uuid}${suffix}`, body);
  // Phala's answer says whether it took the change or only queued it.
  trace("phala.change", { cvm: cvm.name, method, suffix, answer: JSON.stringify(answer ?? null).slice(0, 400) });
  return answer;
}

async function instances(): Promise<Cvm[]> {
  const list = await phala<Cvm[]>("GET", `/apps/${appId}/cvms`);
  if (!Array.isArray(list)) {
    throw new Error("Phala did not return the application's instances as a list");
  }
  return list;
}

async function waitForStatus(cvm: Cvm, wanted: string, timeoutMs: number): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const state = await phala<{ status: string; boot_progress?: string; boot_error?: string }>("GET", `/cvms/${cvm.vm_uuid}/state`);
    if (state.status === wanted && (wanted !== "running" || state.boot_progress === "done")) {
      return;
    }
    if (state.boot_error) {
      throw new Error(`${cvm.name} failed to boot: ${state.boot_error}`);
    }
    if (performance.now() > deadline) {
      throw new Error(`${cvm.name} is ${state.status} (${state.boot_progress ?? ""}), not ${wanted}, after ${timeoutMs / 1000} s`);
    }
    await sleep(5_000);
  }
}

/**
 * Running with what the last change set. Phala applies a change as an
 * operation of its own: it restarts an instance that was running and leaves
 * a stopped one stopped. So this waits for that operation to end and starts
 * the instance only if it ended stopped.
 */
async function waitUntilRunning(cvm: Cvm): Promise<void> {
  // The change is queued; give Phala a moment to open its operation.
  await sleep(10_000);
  const deadline = performance.now() + 10 * 60_000;
  for (;;) {
    const now = await phala<{ status: string; in_progress: boolean }>("GET", `/cvms/${cvm.vm_uuid}`);
    if (!now.in_progress) {
      if (now.status === "stopped") {
        // Phala answers 409 while an operation of its own still runs, which
        // it may between two steps of one restart: that restart starts it.
        await change(cvm, "POST", "/start").catch((error: unknown) => {
          if (!String(error).includes("HTTP 409")) {
            throw error;
          }
          trace("start.left_to_phala");
        });
      }
      break;
    }
    if (performance.now() > deadline) {
      throw new Error(`Phala's operation on ${cvm.name} did not end in 10 minutes`);
    }
    await sleep(5_000);
  }
  await waitForStatus(cvm, "running", 15 * 60_000);
}

/**
 * One call to the Base RPC. A rate limit, which the public RPC answers to the
 * walk of authorizations, is waited out up to five times, 75 seconds in all.
 */
async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(rpcURL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(30_000),
    });
    const answer = (await response.json().catch(() => ({}))) as { result?: T; error?: { message: string } };
    if (answer.result !== undefined) {
      return answer.result;
    }
    const message = answer.error?.message ?? `HTTP ${response.status}`;
    const limited = response.status === 429 || /rate limit/i.test(message);
    if (!limited || attempt > 5) {
      throw new Error(`Base ${method}: ${message}`);
    }
    trace("rpc.rate_limited", { method, attempt });
    await sleep(attempt * 5_000);
  }
}

function keccak(text: string): string {
  return Buffer.from(keccak_256(new TextEncoder().encode(text))).toString("hex");
}

/** Whether the contract allows the hash, at the newest block. */
async function isAllowed(composeHash: string): Promise<boolean> {
  const data = `0x${keccak("allowedComposeHashes(bytes32)").slice(0, 8)}${composeHash}`;
  return BigInt(await rpc<string>("eth_call", [{ to: record.appId, data }, "latest"])) === 1n;
}

/**
 * Whether Phala's KMS allows the hash yet. It reads the contract at its own
 * finalized block, which has trailed the finalized block of public RPCs by
 * more than ten minutes, and Phala drops a compose it does not see as allowed
 * without an error. So this is asked of Phala, not computed from the chain.
 */
async function phalaAllows(cvm: Cvm, composeHash: string): Promise<boolean> {
  return (await phala<{ is_allowed: boolean }>("POST", `/cvms/${cvm.vm_uuid}/is-allowed`, { compose_hash: composeHash })).is_allowed;
}

/**
 * Every compose hash the contract ever allowed, with the transaction that
 * allowed it.
 * ponytail: walks every block since the contract was created, 10 000 at a
 * time (1 470 requests in 5 minutes on 2026-12-30). Keep a cursor in a release
 * or use an indexer when this gets slow.
 */
async function authorizations(): Promise<Map<string, string>> {
  const topic = `0x${keccak("ComposeHashAdded(bytes32)")}`;
  const last = Number(await rpc<string>("eth_blockNumber", []));
  const found = new Map<string, string>();
  for (let from = record.createdAtBlock; from <= last; from += 10_000) {
    const to = Math.min(from + 9_999, last);
    const logs = await rpc<{ data: string; transactionHash: string }[]>("eth_getLogs", [
      { address: record.appId, topics: [topic], fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` },
    ]);
    for (const log of logs) {
      found.set(log.data.replace(/^0x/, "").slice(0, 64), log.transactionHash);
    }
  }
  return found;
}

function gh(args: string[]): { ok: boolean; out: string } {
  const result = spawnSync("gh", args, { encoding: "utf8" });
  return { ok: result.status === 0, out: `${result.stdout}${result.stderr}` };
}

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortedKeys);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedKeys((value as Record<string, unknown>)[key])]));
  }
  return value;
}

/**
 * The compose hash of a manifest, as Phala computes it: SHA-256 of the JSON
 * with sorted keys and arrays in their own order.
 */
function manifestHash(manifest: Manifest): string {
  return createHash("sha256").update(JSON.stringify(sortedKeys(manifest))).digest("hex");
}

function releaseTag(composeHash: string): string {
  return `compose-${composeHash}`;
}

function summary(text: string): void {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  }
}

/** The key the secrets are encrypted to, proven to be the on-chain KMS's. */
async function envEncryptionKey(): Promise<string> {
  const key = await phala<{ public_key: string; signature: string }>("GET", `/kms/${kmsSlug}/pubkey/${appId}`);
  const signer = verifyEnvEncryptPublicKeyLegacy(Buffer.from(key.public_key, "hex"), Buffer.from(key.signature, "hex"), appId);
  const kmsInfo = await rpc<string>("eth_call", [{ to: record.kmsContract, data: `0x${keccak("kmsInfo()").slice(0, 8)}` }, "finalized"]);
  if (!signer || !kmsInfo.includes(signer.replace(/^0x/, ""))) {
    throw new Error("the env encryption key is not signed by the KMS in the contract; refusing to encrypt the secrets to it");
  }
  return key.public_key;
}

async function encryptedEnv(silentMode: "on" | "off"): Promise<string> {
  const values = envNames.map((key) => {
    if (key === "SILENT_MODE") {
      return { key, value: silentMode };
    }
    return { key, value: secret(key) };
  });
  return encryptEnvVars(values, await envEncryptionKey());
}

async function publishPins(pinSet: Awaited<ReturnType<typeof capturePinSet>>): Promise<number> {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    // Signed anew each time: the version is the clock, read again.
    const envelope = signPinSet(pinSet, secret("EMBED_PINS_PRIVATE_KEY"), new Date());
    let status = 0;
    try {
      const response = await fetch(embedPinsURL, {
        method: "PUT",
        headers: { authorization: `Bearer ${secret("EMBED_PINS_PUBLISH_TOKEN")}`, "content-type": "application/json" },
        body: JSON.stringify(envelope),
        signal: AbortSignal.timeout(30_000),
      });
      status = response.status;
    } catch {
      // No answer: the file may or may not be published. Publish a newer one.
    }
    if (status >= 200 && status < 300) {
      writeFileSync(`${outDirectory}/embed-signed-pins.json`, `${JSON.stringify(envelope)}\n`);
      return trace("pins.published", { attempt });
    }
    trace("pins.put_failed", { attempt, status });
    if (status === 401 || status === 403) {
      throw new Error("pins-worker refused the publish token; the instance stays silent");
    }
    // A second later the clock gives a higher version.
    await sleep(1_500);
  }
  throw new Error("the pins could not be published in 5 attempts; the instance stays silent");
}

async function sleepUntil(elapsedMs: number, reason: string): Promise<void> {
  const wait = elapsedMs - (performance.now() - started);
  if (wait > 0) {
    trace("wait", { reason, ms: Math.round(wait) });
    await sleep(wait);
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { "image-digest": { type: "string" } } });
  const digest = values["image-digest"] ?? "";
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
    throw new Error("--image-digest sha256:<64 hex> is required");
  }
  const build = await imageBuild(image, digest);
  const compose = readFileSync("deploy/phala/docker-compose.yml", "utf8").replaceAll("__IMAGE__", `${image}@${digest}`);
  if (compose.includes("REPLACE_ME")) {
    throw new Error("the compose still has a placeholder");
  }

  // --- Which instance, and which compose hash ---------------------------
  const found = await instances();
  const [cvm] = found;
  if (!cvm) {
    throw new Error(`application ${appId} has no instance; this workflow never creates one`);
  }
  trace("instances", { instances: found.map((each) => ({ name: each.name, status: each.status, composeHash: each.compose_hash })) });
  const current = await phala<Manifest>("GET", `/cvms/${cvm.vm_uuid}/compose_file`);
  const sameEnvNames = JSON.stringify([...current.allowed_envs].sort()) === JSON.stringify([...envNames].sort());
  if (!sameEnvNames) {
    trace("allowed_envs", { from: current.allowed_envs, to: envNames });
  }
  // The same names stay in the instance's own order: the hash covers it.
  // Other names are sent with update_env_vars: without it Phala keeps the
  // instance's allowed_envs and ignores the list in the manifest.
  const manifest: Manifest = { ...current, docker_compose_file: compose };
  const envNamesChange: { update_env_vars?: true } = {};
  if (!sameEnvNames) {
    manifest.allowed_envs = envNames;
    envNamesChange.update_env_vars = true;
  }
  let composeHash = cvm.compose_hash;
  if (compose !== current.docker_compose_file || !sameEnvNames) {
    // Registers the compose with Phala and returns its hash; the instance
    // keeps running what it runs until the compose_file change below.
    composeHash = (await phala<{ compose_hash: string }>("POST", `/cvms/${cvm.vm_uuid}/compose_file/provision`, { ...manifest, ...envNamesChange })).compose_hash;
    // Phala answers with the hash of what it registered, which is not always
    // what it was sent. Nothing is stopped yet, so a difference ends the run.
    const expected = manifestHash(manifest);
    if (composeHash !== expected) {
      throw new Error(`Phala registered the compose ${composeHash}, not the manifest of this run (${expected}): it changed the manifest, the env names included. Nothing was stopped or changed`);
    }
  }
  trace("compose_hash", { composeHash, imageDigest: digest });

  // --- Release evidence and authorization -------------------------------
  const tag = releaseTag(composeHash);
  const allowed = await isAllowed(composeHash);
  if (!allowed && !gh(["release", "view", tag]).ok) {
    writeFileSync(`${outDirectory}/app-compose.json`, `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(`${outDirectory}/docker-compose.pinned.yml`, compose);
    const notes = [`Compose hash \`${composeHash}\``, `Image \`${image}@${digest}\``, `Source ${build.revision}`, `Build ${build.runURL}`].join("\n\n");
    const created = gh(["release", "create", tag, "--target", build.revision, "--title", `Compose ${composeHash.slice(0, 12)}`, "--notes", notes, `${outDirectory}/app-compose.json`, `${outDirectory}/docker-compose.pinned.yml`]);
    if (!created.ok) {
      throw new Error(`could not publish the release ${tag}: ${created.out}`);
    }
    trace("release.published", { tag });
  }
  const authorized = await authorizations();
  for (const [hash, transaction] of authorized) {
    if (!(await isAllowed(hash))) {
      continue;
    }
    const release = gh(["release", "view", releaseTag(hash), "--json", "body", "--jq", ".body"]);
    if (!release.ok) {
      throw new Error(`the contract allows ${hash}, which has no release ${releaseTag(hash)}`);
    }
    if (!release.out.includes(transaction)) {
      gh(["release", "edit", releaseTag(hash), "--notes", `${release.out.trim()}\n\nAuthorized in https://basescan.org/tx/${transaction}`]);
    }
  }
  if (!allowed) {
    summary(
      [
        `## The compose hash is not authorized`,
        `Release: \`${tag}\`. Nothing was stopped or changed.`,
        `Send this from the Safe, wait for Base to finalize it (about 20 minutes), then run this workflow again with the same image digest:`,
        `- To: \`${record.appId}\``,
        `- Value: 0`,
        `- Data: \`0x${keccak("addComposeHash(bytes32)").slice(0, 8)}${composeHash}\``,
      ].join("\n\n"),
    );
    process.exitCode = 2;
    return;
  }
  if (!(await phalaAllows(cvm, composeHash))) {
    summary(`## Phala does not see the authorization yet\n\nThe contract allows \`${composeHash}\`, but Phala's KMS reads a finalized block that does not hold the transaction yet. Nothing was stopped or changed. Run this workflow again in a few minutes.`);
    process.exitCode = 2;
    return;
  }

  // --- Stop every instance: nothing above changed one -------------------
  for (const each of found) {
    if (each.status !== "stopped") {
      await change(each, "POST", "/stop");
    }
  }
  for (const each of found) {
    await waitForStatus(each, "stopped", 10 * 60_000);
  }
  const stoppedAt = trace("stopped");

  // --- The new image, silent --------------------------------------------
  const silentEnv = await encryptedEnv("on");
  if (composeHash === cvm.compose_hash) {
    await change(cvm, "PATCH", "/envs", { encrypted_env: silentEnv, env_keys: envNames });
  } else {
    await change(cvm, "PATCH", "/compose_file", { compose_hash: composeHash, encrypted_env: silentEnv, env_keys: envNames, ...envNamesChange });
    // Phala applies the compose after it answers. Starting the instance
    // before that starts the old image.
    const deadline = performance.now() + 5 * 60_000;
    while ((await phala<Cvm>("GET", `/cvms/${cvm.vm_uuid}`)).compose_hash !== composeHash) {
      if (performance.now() > deadline) {
        throw new Error(`Phala did not apply the compose ${composeHash} in 5 minutes; the instance stays stopped`);
      }
      await sleep(5_000);
    }
    trace("compose.applied");
  }
  await waitUntilRunning(cvm);
  trace("silent.running");

  // --- Pins from the silent instance ------------------------------------
  const attestation = await phala<Parameters<typeof capturePinSet>[0] & { is_online: boolean }>("GET", `/cvms/${cvm.vm_uuid}/attestation`);
  if (!attestation.is_online || createHash("sha256").update(attestation.tcb_info.app_compose).digest("hex") !== composeHash) {
    throw new Error("the instance does not attest the compose this run deployed");
  }
  writeFileSync(`${outDirectory}/attestation.json`, JSON.stringify(attestation));
  // The release gets the manifest byte for byte as attested: its SHA-256 is
  // the compose hash, which the copy written before the authorization is not.
  writeFileSync(`${outDirectory}/app-compose.json`, attestation.tcb_info.app_compose);
  gh(["release", "upload", tag, `${outDirectory}/app-compose.json`, "--clobber"]);
  const pinSet = await capturePinSet(attestation, { appId, composeHash, imageDigest: digest }, loadDcapVerifyQuote(pccsURL));
  trace("pins.captured", { pinSet });

  await sleepUntil(stoppedAt + handshakeWaitMs, "HANDSHAKE_WAIT after the stop");
  const publishedAt = await publishPins(pinSet);

  // --- Leave silent mode ------------------------------------------------
  await sleepUntil(publishedAt + pinsMarginMs, "PINS_MARGIN after the publish");
  await change(cvm, "PATCH", "/envs", { encrypted_env: await encryptedEnv("off"), env_keys: envNames });
  trace("listening.requested");
  await waitUntilRunning(cvm);

  const running = (await instances()).filter((each) => each.status === "running");
  if (running.length !== 1 || running[0]?.compose_hash !== composeHash) {
    throw new Error(`expected one running instance on ${composeHash}, found ${running.map((each) => `${each.name} on ${each.compose_hash}`).join(", ") || "none"}`);
  }
  const origin = `https://${appId}-80.${cvm.gateway.base_domain}`;
  const deadline = performance.now() + 10 * 60_000;
  for (;;) {
    // Any answer of the service's own means it listens; the gateway answers
    // 502 or 503 for a port nobody listens on.
    const status = await fetch(origin, { signal: AbortSignal.timeout(10_000) }).then((response) => response.status, () => 0);
    if (status > 0 && status < 500) {
      trace("first_listen", { origin, status });
      break;
    }
    if (performance.now() > deadline) {
      throw new Error(`${origin} does not answer 10 minutes after leaving silent mode`);
    }
    await sleep(5_000);
  }
  summary(`## Deployed\n\nCompose hash \`${composeHash}\`, image \`${image}@${digest}\`, origin ${origin}`);
}

await main();
