export const errorMarker = "MARKER-PROXY-ERROR-7f3a";

export type Scenario =
  | "reply"
  | "unavailable"
  | "html"
  | "noMetadata"
  | "badMetadata"
  | "partialMetadata"
  | "lengthLimited"
  | "otherModel"
  | "malformedChunk"
  | "inBandError"
  | "dropMidStream"
  | "dropAfterDone"
  | "holdAfterDone"
  | "stall"
  | "noFinish"
  | "noDone"
  | "badRequest"
  | "redirect"
  | "otherProvider"
  | "noUsage";

export type Frame = { event?: string; data: unknown };

export function chunk(content: string | null, finishReason: string | null = null): Frame {
  return { data: { choices: [{ index: 0, delta: { content }, finish_reason: finishReason }] } };
}

export const usageFrame: Frame = { data: { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } } };

export function streamFrames(scenario: Scenario, provider: string, model: string, deltas: string[]): Frame[] {
  const metadata: Frame = { event: "metadata", data: { resolved_provider: provider, resolved_model: model } };
  const text = deltas.map((delta) => chunk(delta));
  const finish = chunk(null, "stop");
  const usage = usageFrame;
  const scripts: Partial<Record<Scenario, Frame[]>> = {
    reply: [metadata, ...text, finish, usage, { data: "[DONE]" }],
    dropAfterDone: [metadata, ...text, finish, usage, { data: "[DONE]" }],
    holdAfterDone: [metadata, ...text, finish, usage, { data: "[DONE]" }],
    noMetadata: [...text, finish, { data: "[DONE]" }],
    badMetadata: [{ event: "metadata", data: `not json ${errorMarker}` }, ...text, finish, { data: "[DONE]" }],
    otherModel: [{ event: "metadata", data: { resolved_provider: provider, resolved_model: "proxy-default-model" } }, ...text, finish, { data: "[DONE]" }],
    lengthLimited: [metadata, ...text, chunk(null, "length"), { data: "[DONE]" }],
    partialMetadata: [{ event: "metadata", data: { resolved_provider: provider } }, ...text, finish, { data: "[DONE]" }],
    otherProvider: [{ event: "metadata", data: { resolved_provider: "unevaluated", resolved_model: model } }, ...text, finish, { data: "[DONE]" }],
    malformedChunk: [metadata, ...text, { data: { choices: `broken ${errorMarker}` } }, finish, { data: "[DONE]" }],
    inBandError: [metadata, ...text, finish, { data: { error: { message: `upstream died ${errorMarker}` } } }, { data: "[DONE]" }],
    noFinish: [metadata, ...text, { data: "[DONE]" }],
    noDone: [metadata, ...text, finish],
    noUsage: [metadata, ...text, finish, { data: "[DONE]" }],
  };
  return scripts[scenario] ?? [metadata, ...text];
}
