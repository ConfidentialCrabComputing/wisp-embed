import { randomUUID } from "node:crypto";
import { encodeRequestPayload, sealRequest } from "../../../../packages/protocol/src/channelFrames.js";
import { chunkBytes, realtimeChunkPath, realtimeDictationPath } from "../../../../packages/protocol/src/realtimeDictation.js";
import type { SessionToken } from "../../../../packages/protocol/src/sessionToken.js";
import { maxMessageBytes } from "../../../../packages/protocol/src/turn.js";
import { createTransport } from "../../../../packages/sdk/src/transport.js";
import { smallUploadBytes } from "../../../../packages/service/src/tunnel.js";
import { call, testDocument } from "../../../../packages/service/tests/helpers/api.js";
import { mintSessionToken } from "../../../../packages/service/tests/helpers/sealed.js";
import { startStack } from "../../../../packages/service/tests/helpers/stack.js";
import type { Stack } from "../../../../packages/service/tests/helpers/stack.js";
import type { ReleaseRules } from "./preregistration.js";
import { bandwidthOf, chunkSizes, externalIDCharacters, largestPromptVariables, longestExternalID, sdkChunkHeaders } from "./tokenSizes.js";
import type { Bandwidth, ChunkSizes } from "./tokenSizes.js";

const variableName = "plan";
const encoder = new TextEncoder();

export interface TokenCase {
  name: string;
  endUserIDCharacters: number;
  endUserIDJSONBytes: number;
  usageGroupIDJSONBytes: number;
  promptVariablesBytes: number;
  sizes: ChunkSizes;
  sealedFrameBytes: number;
  httpBodyBytes: number[];
  outerStatuses: number[];
  startStatus: number;
  chunkStatus: number;
}

export interface TokenSummary {
  caps: { promptVariablesBytes: number; externalIDCharacters: number; overCapStatuses: Record<string, number> };
  cases: TokenCase[];
  bandwidth: Record<string, Bandwidth>;
  smallUploadBytes: number;
  smallUploadBytesInCode: number;
  underSmallUpload: boolean;
  matchesSDK: boolean;
  accepted: boolean;
  verdict: "pass" | "fail";
}

interface Mint {
  endUserID: string;
  usageGroupID?: string;
  promptVariables: Record<string, string>;
}

function jsonBytes(value: unknown): number {
  if (value === undefined) {
    return 0;
  }
  return encoder.encode(JSON.stringify(value)).byteLength;
}

async function mintStatus(stack: Stack, mint: Mint): Promise<number> {
  const answer = await call(stack.service.url, "POST", `/v1/assistants/${stack.assistant.assistantID}/session-tokens`, { key: stack.key, body: mint });
  return answer.status;
}

/*
 * Starts a realtime dictation and sends chunk 0 through the SDK's own
 * transport, as the SDK's accepted dictation does, recording every outer
 * HTTP body the chunk request posts to the tunnel. The token stays in
 * memory only.
 */
async function measureCase(stack: Stack, name: string, mint: Mint, key: CryptoKey): Promise<TokenCase> {
  const minted: SessionToken = await mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID: stack.assistant.assistantID, ...mint });
  const posted: { bytes: number; status: number }[] = [];
  const recordingFetch: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    let bytes = 0;
    if (init?.body instanceof Uint8Array) {
      bytes = init.body.byteLength;
    }
    posted.push({ bytes, status: response.status });
    return response;
  };
  const transport = createTransport({ serviceURL: stack.service.url, getSessionToken: async () => minted, verification: "off", fetch: recordingFetch });
  const { assistantID } = stack.assistant;
  const dictationID = randomUUID();
  const started = await transport.send(realtimeDictationPath(assistantID, dictationID), { method: "PUT", body: JSON.stringify({ language: "en", roomBytes: maxMessageBytes }) });
  if (!(started instanceof Response) || started.status !== 200) {
    throw new Error(`The ${name} start was not accepted`);
  }
  const { acceptanceID } = (await started.json()) as { acceptanceID: string };
  const path = realtimeChunkPath(assistantID, dictationID, acceptanceID, 0);
  const before = posted.length;
  const chunk = await transport.send(path, { method: "PUT", body: new Uint8Array(chunkBytes), contentType: "application/octet-stream", observeStatus: false });
  const chunkPosts = posted.slice(before);
  let chunkStatus = 0;
  if (chunk instanceof Response) {
    chunkStatus = chunk.status;
    await chunk.body?.cancel();
  }
  const sizes = chunkSizes(minted.token, path, chunkBytes);
  const payload = encodeRequestPayload({ method: "PUT", path, headers: sdkChunkHeaders(minted.token) }, new Uint8Array(chunkBytes));
  const sealedFrameBytes = (await sealRequest(key, 1, payload)).byteLength;
  await transport.send(realtimeDictationPath(assistantID, dictationID), { method: "DELETE" });
  transport.close();
  return {
    name,
    endUserIDCharacters: [...mint.endUserID].length,
    endUserIDJSONBytes: jsonBytes(mint.endUserID),
    usageGroupIDJSONBytes: jsonBytes(mint.usageGroupID),
    promptVariablesBytes: jsonBytes(mint.promptVariables),
    sizes,
    sealedFrameBytes,
    httpBodyBytes: chunkPosts.map((each) => each.bytes),
    outerStatuses: chunkPosts.map((each) => each.status),
    startStatus: started.status,
    chunkStatus,
  };
}

/*
 * Measure 8 of #180: the size on the wire of a realtime chunk request with
 * the longest legal Session Token (Prompt Variables at their cap, End User
 * and usage group IDs of 256 characters that JSON escapes to 6 bytes each)
 * and with a short one, sent for real through a local service, and the
 * upload bandwidth they need.
 */
export async function runToken(rules: ReleaseRules): Promise<TokenSummary> {
  const stack = await startStack();
  try {
    const replaced = await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ dictation: true, realtimeDictation: true }) });
    if (replaced.status !== 200) {
      throw new Error(`Turning realtime dictation on answered ${replaced.status}`);
    }
    const capBytes = rules.token.promptVariablesBytes;
    const longest: Mint = { endUserID: longestExternalID(), usageGroupID: longestExternalID(), promptVariables: largestPromptVariables(variableName, capBytes) };
    const overCapStatuses = {
      promptVariables: await mintStatus(stack, { ...longest, promptVariables: largestPromptVariables(variableName, capBytes + 1) }),
      endUserID: await mintStatus(stack, { ...longest, endUserID: `${longest.endUserID}a` }),
      usageGroupID: await mintStatus(stack, { ...longest, usageGroupID: `${longest.usageGroupID ?? ""}a` }),
    };
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    const cases = [await measureCase(stack, "longest", longest, key), await measureCase(stack, "short", { endUserID: "end-user-7c1e", promptVariables: { [variableName]: "pro" } }, key)];
    const bandwidth = Object.fromEntries(cases.map((each) => [each.name, bandwidthOf(each.sealedFrameBytes, rules.token.chunksPerSecond, rules.token.catchUpInFlight, chunkBytes)]));
    const boundary = Math.min(rules.token.smallUploadBytes, smallUploadBytes);
    const underSmallUpload = cases.every((each) => each.httpBodyBytes.every((bytes) => bytes <= boundary));
    const matchesSDK = cases.every((each) => each.sealedFrameBytes === each.sizes.frameBytes && each.httpBodyBytes.length === 1 && each.httpBodyBytes[0] === each.sizes.frameBytes);
    const accepted = cases.every((each) => each.chunkStatus === 204 && each.outerStatuses.every((status) => status === 200));
    const capsHold = Object.values(overCapStatuses).every((status) => status === 400);
    let verdict: TokenSummary["verdict"] = "fail";
    if (underSmallUpload && matchesSDK && accepted && capsHold) {
      verdict = "pass";
    }
    return {
      caps: { promptVariablesBytes: capBytes, externalIDCharacters, overCapStatuses },
      cases,
      bandwidth,
      smallUploadBytes: rules.token.smallUploadBytes,
      smallUploadBytesInCode: smallUploadBytes,
      underSmallUpload,
      matchesSDK,
      accepted,
      verdict,
    };
  } finally {
    await stack.close();
  }
}

export function tokenMarkdown(label: string, summary: TokenSummary): string {
  const caseRows = summary.cases.map(
    (each) =>
      `| ${each.name} | ${each.sizes.tokenBytes} | ${each.endUserIDJSONBytes} | ${each.usageGroupIDJSONBytes} | ${each.promptVariablesBytes} | ${each.sizes.innerRequestBytes} | ${each.sizes.paddedBytes} | ${each.sealedFrameBytes} | ${each.httpBodyBytes.join(", ")} | ${each.outerStatuses.join(", ")} / ${each.chunkStatus} |`,
  );
  const bandwidthRows = Object.entries(summary.bandwidth).map(
    ([name, each]) =>
      `| ${name} | ${each.chunksPerSecond} | ${each.bytesPerSecond} | ${(each.bitsPerSecond / 1000).toFixed(1)} kbit/s | ${each.audioBytesPerSecond} | ${each.overheadRatio.toFixed(2)} | ${each.catchUpInFlight} | ${each.inFlightBytes} |`,
  );
  return [
    `# ${label}: realtime chunk size with the longest Session Token (#180, measure 8)`,
    "",
    `Verdict: **${summary.verdict}**. Chunk frames under the ${summary.smallUploadBytes}-byte small-upload boundary (code: ${summary.smallUploadBytesInCode}): ${summary.underSmallUpload}. Computed sizes equal the SDK's sealed HTTP body: ${summary.matchesSDK}. Chunks accepted by the local service: ${summary.accepted}.`,
    "",
    `Caps: Prompt Variables ${summary.caps.promptVariablesBytes} bytes of JSON, End User and usage group IDs ${summary.caps.externalIDCharacters} characters. One byte or character more answers ${JSON.stringify(summary.caps.overCapStatuses)}.`,
    "",
    "| Token | Token bytes | End User ID JSON bytes | Usage group ID JSON bytes | Prompt Variables bytes | Inner request | Padded plaintext | Sealed frame | HTTP body | Outer / inner status |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...caseRows,
    "",
    "| Token | Chunks/s | Upload bytes/s | Upload | Audio bytes/s | Upload / audio | Catch-up in flight | Bytes in flight |",
    "|---|---|---|---|---|---|---|---|",
    ...bandwidthRows,
    "",
  ].join("\n");
}
