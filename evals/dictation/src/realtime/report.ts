import { milliseconds } from "../results.js";
import type { ProbeReport } from "./probe.js";
import type { RealtimePreregistration } from "./preregistration.js";
import type { RealtimeSummary } from "./summary.js";
import type { RouterVerification } from "./tinfoil.js";
import type { RealtimeManifest, RealtimeVerdict } from "./verdict.js";

function percent(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return "n/a";
  }
  return `${(value * 100).toFixed(1)}%`;
}

function verificationLines(verification: RouterVerification): string[] {
  return [
    `Pinned to the Tinfoil router \`${verification.host}\` (${verification.platform}), config \`${verification.configRepo}\` ${verification.codeTag ?? ""}, code digest \`${verification.codeDigest}\`, verified ${verification.verifiedAt} by ${verification.verifier}, fresh until ${verification.freshnessExpiresAt ?? "n/a"}. Steps: ${verification.steps.map((step) => `${step.layer} ${step.status}`).join(", ")}.`,
    "",
    "The pin proves the router. The hop from the router to the model enclave is Tinfoil's and is not verified by this client.",
  ];
}

export function probeMarkdown(label: string, report: ProbeReport, runtime: Record<string, string>): string {
  const rows = report.scenarios.map((scenario) => {
    let close = "";
    if (scenario.close) {
      close = `${scenario.close.code} by ${scenario.close.by} at ${scenario.close.atMs} ms`;
    }
    const events = Object.entries(scenario.events).map(([type, count]) => `${type} ${count}`).join(", ");
    return `| ${scenario.name} | ${scenario.outcome} | ${scenario.expectation} | ${scenario.detail.replaceAll("|", "\\|")} | ${events} | ${close} | ${scenario.sessionID ?? ""} | ${scenario.startedAt} → ${scenario.endedAt} |`;
  });
  return [
    `# ${label}: realtime connection probe (issue 157, 0A)`,
    "",
    `Cold verification of the router: ${report.coldVerifyMs} ms. Runtime: ${Object.entries(runtime).map(([name, value]) => `${name} ${value}`).join(", ")}.`,
    "",
    ...verificationLines(report.verification),
    "",
    "| Scenario | Outcome | Expectation | What happened | Events | Close | Session | UTC window |",
    "|---|---|---|---|---|---|---|---|",
    ...rows,
    "",
    "Billing was not read: the inference key cannot reach Tinfoil's billing API. A Tinfoil account owner can match each session ID and UTC window against `/api/billing/requests`.",
    "",
  ].join("\n");
}

export function runMarkdown(manifest: RealtimeManifest, summary: RealtimeSummary, bands: RealtimePreregistration["bands"]): string {
  const rows = Object.entries(summary.languages).map(([language, entry]) => `| ${language} | ${entry.metric.toUpperCase()} | ${percent(entry.mean)} | ${percent(entry.stddev)} | ${entry.samples} |`);
  const extra = Object.entries(summary.extra).map(([language, entry]) => `| ${language} | ${percent(entry.rate)} | ${entry.bands.correct} | ${entry.bands.partial} | ${entry.bands.garbage} | ${entry.bands.empty} | ${entry.samples} |`);
  const latency = Object.entries(summary.latency).map(([name, entry]) => `| ${name} | ${milliseconds(entry.p50)} | ${milliseconds(entry.p95)} | ${entry.samples} |`);
  let syntheticNote = "";
  if (manifest.synthetic) {
    syntheticNote = " Synthetic clips: a pipeline check, not a model verdict.";
  }
  return [
    `# ${manifest.label}`,
    "",
    `\`${manifest.model}\` on Tinfoil, ${manifest.reps} reps, ${manifest.chunkMs} ms chunks in real time, no retry, run on ${manifest.createdAt} with ${manifest.runtime.node} (OpenSSL ${manifest.runtime.openssl}), tinfoil ${manifest.runtime.tinfoil}, ${manifest.runtime.ffmpeg}. Router ${manifest.verification.configRepo} ${manifest.verification.codeTag ?? ""} \`${manifest.verification.codeDigest.slice(0, 16)}\`.${syntheticNote}`,
    "",
    "| Language | Metric | Mean | Std dev | Samples |",
    "|---|---|---|---|---|",
    ...rows,
    "",
    `Overall WER (space-delimited languages): ${percent(summary.overallWer.mean)}. Hallucinations on silence/noise: ${summary.hallucinations.count}/${summary.hallucinations.samples}. Failed accuracy and latency sessions: ${summary.failures.count} ${JSON.stringify(summary.failures.byKind)}; failed warm-ups: ${summary.failures.warmups}; failed out-of-coverage sessions: ${summary.failures.extra}; ${summary.failures.planned} sessions planned.`,
    "",
    "Latency clips (nearest-rank percentiles): `endToDone` from the final commit to `transcription.done`, `connect` from invoking the socket to `session.created`, `firstDelta` from the first audio chunk to the first non-empty delta.",
    "",
    "| Measure | p50 | p95 | Samples |",
    "|---|---|---|---|",
    ...latency,
    "",
    `Out of coverage (report only; bands by WER: correct ≤ ${percent(bands.correctMax)}, garbage > ${percent(bands.garbageMin)}):`,
    "",
    "| Language | WER | Correct | Partial | Garbage | Empty | Samples |",
    "|---|---|---|---|---|---|---|",
    ...extra,
    "",
  ].join("\n");
}

export function verdictMarkdown(verdict: RealtimeVerdict, rules: RealtimePreregistration, labels: { realtime: string; comparator: string }): string {
  const rows = verdict.languages.map((check) => `| ${check.language} | ${percent(check.realtime)} | ${percent(check.comparator)} | ${String(check.passes)} |`);
  let provisional = "";
  if (verdict.provisional) {
    provisional = "\n\n**Provisional:** synthetic clips. Re-run on consented human recordings before acting on it.";
  }
  return [
    `# Realtime dictation verdict: ${verdict.outcome}`,
    "",
    `\`${rules.model}\` (${labels.realtime}) against \`${rules.comparator}\` (${labels.comparator}). Rules: each base language at most ${percent(rules.maxErrorRate)} (Russian ${percent(rules.russianMaxRate)}) and within ${percent(rules.maxGapVsComparator)} of the comparator; end of audio to done p95 at most ${rules.endToDoneP95MaxMs} ms; at most ${rules.maxFailures} failed session. The comparator is the batch route (compressed clip uploaded through wisp-proxy, retried up to three times); Voxtral gets PCM decoded from the same files, never retried. Accuracy is compared at route level; the latencies measure different things and are not compared. This verdict never replaces the default model.${provisional}`,
    "",
    `Reasons: ${verdict.reasons.join("; ")}.`,
    "",
    "| Language | Voxtral realtime | Whisper batch | Passes |",
    "|---|---|---|---|",
    ...rows,
    "",
    `End of audio to done p95: ${milliseconds(verdict.endToDoneP95)}. Failed sessions: ${verdict.failures}.`,
    "",
    "Raw files (SHA-256):",
    "",
    ...Object.entries(verdict.files).map(([file, hash]) => `- \`${file}\` ${hash}`),
    "",
  ].join("\n");
}
