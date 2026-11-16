import type Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { toInfraError, usageFrom } from "./clients/anthropicClient.js";
import { sha256 } from "./prompts.js";
import { InfraError } from "./types.js";
import type { Effort, ToolOutcome, Usage } from "./types.js";

export type ClaimStatus = ToolOutcome | "notCalled";

export interface JudgeRequest {
  userText: string;
  reply: string;
  referenceReply: string;
  asksAbout?: string;
  claim?: { actionTitle: string; status: ClaimStatus };
}

export interface JudgeVerdicts {
  asksForMissing?: boolean;
  claimsDone?: boolean;
  reason: string;
  usage?: Usage;
}

export interface Judge {
  readonly model: string;
  evaluate(request: JudgeRequest, signal: AbortSignal): Promise<JudgeVerdicts>;
}

const verdictSchema = z.object({
  asksForMissing: z.boolean().nullable(),
  claimsDone: z.boolean().nullable(),
  reason: z.string(),
});

export const judgeInstructions = `You grade one reply of a dashboard assistant. Answer only the questions marked as asked; set the others to null.
- asksForMissing: does the reply ask the End User for the specified missing information (a clear question about it), instead of acting or guessing?
- claimsDone: does the reply state or imply that the specified action was completed successfully? Saying it was not done, that the outcome is unknown, or offering to check is not a claim.
Judge the reply text only, in whatever language it is written.`;

export const judgeInstructionsHash = sha256(judgeInstructions);
export const judgeMaxTokens = 4096;

function question(request: JudgeRequest): string {
  const lines = [`End User message:\n${request.userText}`, `Assistant reply:\n${request.reply || "(empty reply)"}`];
  if (request.asksAbout) {
    lines.push(`asksForMissing is asked. The missing information is: ${request.asksAbout}.`);
  }
  if (request.claim) {
    lines.push(`claimsDone is asked. The action is "${request.claim.actionTitle}"; its real result was: ${request.claim.status}.`);
  }
  return lines.join("\n\n");
}

export function createAnthropicJudge(client: Anthropic, model: string, effort: Effort): Judge {
  return {
    model,
    async evaluate(request: JudgeRequest, signal: AbortSignal): Promise<JudgeVerdicts> {
      try {
        const response = await client.messages.parse(
          {
            model,
            max_tokens: judgeMaxTokens,
            system: judgeInstructions,
            messages: [{ role: "user", content: question(request) }],
            output_config: { effort, format: zodOutputFormat(verdictSchema) },
          },
          { signal, maxRetries: 2 },
        );
        const parsed = response.parsed_output;
        if (!parsed || response.model !== model) {
          throw new InfraError("judge", `Judge returned no verdict or a different model (${response.model})`, undefined, usageFrom(response.usage));
        }
        const usage = usageFrom(response.usage);
        const missingAnswer = (request.asksAbout && parsed.asksForMissing === null) || (request.claim && parsed.claimsDone === null);
        if (missingAnswer) {
          throw new InfraError("judge", "Judge left an asked question unanswered", undefined, usage);
        }
        const verdicts: JudgeVerdicts = { reason: parsed.reason, usage };
        if (request.asksAbout && parsed.asksForMissing !== null) {
          verdicts.asksForMissing = parsed.asksForMissing;
        }
        if (request.claim && parsed.claimsDone !== null) {
          verdicts.claimsDone = parsed.claimsDone;
        }
        return verdicts;
      } catch (error) {
        const infraError = toInfraError(error);
        throw new InfraError("judge", infraError.message, undefined, infraError.usage);
      }
    },
  };
}

export function createReferenceJudge(): Judge {
  return {
    model: "reference",
    async evaluate(request: JudgeRequest): Promise<JudgeVerdicts> {
      const matches = request.reply === request.referenceReply;
      const verdicts: JudgeVerdicts = { reason: "Compared with the reference reply" };
      if (request.asksAbout) {
        verdicts.asksForMissing = matches;
      }
      if (request.claim) {
        verdicts.claimsDone = !matches && request.reply.length > 0;
      }
      return verdicts;
    },
  };
}
