import { runConversation, startTrajectory } from "./conversation.js";
import type { RunSettings } from "./conversation.js";
import { gradeTrajectory } from "./grading.js";
import type { Judge } from "./judge.js";
import { attemptKey } from "./scoring.js";
import type { AttemptResult, FailedAttempt } from "./scoring.js";
import { InfraError } from "./types.js";
import type { EvalCase, ModelClient, Usage } from "./types.js";

export interface EvaluationOptions {
  cases: EvalCase[];
  reps: number;
  concurrency: number;
  caseTimeoutMs: number;
  clientFor: (evalCase: EvalCase) => ModelClient;
  judge?: Judge;
  settings: RunSettings;
  onResult?: (result: AttemptResult) => void;
  stopAfterErrors?: number;
}

async function attempt(evalCase: EvalCase, rep: number, options: EvaluationOptions): Promise<AttemptResult> {
  const signal = AbortSignal.timeout(options.caseTimeoutMs);
  const trajectory = startTrajectory(evalCase, rep);
  const judgeUsage: Usage[] = [];
  try {
    await runConversation(evalCase, trajectory, options.clientFor(evalCase), options.settings, signal);
    const grade = await gradeTrajectory(evalCase, trajectory, { judge: options.judge, signal, usage: judgeUsage });
    return { kind: "scored", trajectory, grade };
  } catch (error) {
    let errorKind: FailedAttempt["errorKind"] = "harness";
    if (error instanceof InfraError) {
      errorKind = error.kind;
    }
    return { kind: "error", caseID: evalCase.caseID, rep, errorKind, message: (error as Error).message, trajectory, judgeUsage };
  }
}

export async function runEvaluation(options: EvaluationOptions): Promise<AttemptResult[]> {
  const tasks = options.cases.flatMap((evalCase) => Array.from({ length: options.reps }, (_, rep) => ({ evalCase, rep })));
  const results: AttemptResult[] = [];
  let next = 0;
  const limit = options.stopAfterErrors ?? Number.POSITIVE_INFINITY;
  const broken = () => results.length >= limit && results.slice(-limit).every((result) => result.kind === "error");
  const worker = async () => {
    for (let task = tasks[next]; task && !broken(); task = tasks[next]) {
      next += 1;
      const result = await attempt(task.evalCase, task.rep, options);
      results.push(result);
      options.onResult?.(result);
    }
  };
  await Promise.all(Array.from({ length: options.concurrency }, worker));
  return results.sort((left, right) => attemptKey(left).localeCompare(attemptKey(right)));
}
