import { z } from "zod";

export const maxSessionTokenLength = 16_500;

export const sessionTokenSchema = z.object({
  token: z
    .string()
    .max(maxSessionTokenLength)
    .regex(/^wst_[A-Za-z0-9_-]+$/),
  expiresAt: z.string().optional(),
  expiresIn: z.int().positive().max(3600),
});

export type SessionToken = z.infer<typeof sessionTokenSchema>;

export const tokenExpired = "tokenExpired";

export function sessionTokenPath(assistantID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/session-tokens`;
}

export const copilotSessionTokenPath = "/v1/copilot/session-tokens";
