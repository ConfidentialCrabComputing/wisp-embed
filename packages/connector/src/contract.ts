import { z } from "zod";

export const fieldKinds = ["number", "price", "text", "longText", "choice", "date"] as const;
export const proposalStates = ["waiting", "applied", "refused", "stale", "failed", "replaced"] as const;
export const tones = ["plain", "good", "warning", "urgent"] as const;
export const maxFieldCharacters = 4000;

const value = z.union([z.string().max(maxFieldCharacters), z.number()]);

/** One line of a proposal card. before is what the business system holds now; value is what would replace it. */
export const proposalFieldSchema = z.object({
  name: z.string(),
  label: z.string(),
  kind: z.enum(fieldKinds),
  before: value.nullable(),
  value,
  editable: z.boolean(),
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  unit: z.string().optional(),
  optional: z.boolean().optional(),
  /** The text is an article: the card can show it as the site will. */
  article: z.boolean().optional(),
  /** One line of a list. The person only decides whether it is part of the change, and tick says how it starts. Left out, its value is empty. */
  tick: z.enum(["in", "out"]).optional(),
});

export const proposalSchema = z.object({
  proposalID: z.string(),
  tool: z.string(),
  title: z.string(),
  note: z.string(),
  /** What the person should see before deciding, such as who receives a message. Contacts are here and never reach the Assistant. */
  about: z.array(z.object({ label: z.string(), value: z.string() })).default([]),
  fields: z.array(proposalFieldSchema),
  /** The ways to approve, the usual one first. Without any, there is one: Approve. */
  outcomes: z.array(z.object({ key: z.string(), label: z.string() })).default([]),
  /** An amount that follows a field, such as the price of the quantity typed. */
  total: z.object({ label: z.string(), field: z.string(), unitPrice: z.number() }).optional(),
  /** Above most, the card asks to look twice. */
  usual: z.object({ field: z.string(), most: z.number(), text: z.string() }).optional(),
  /** Other things to do with the same subject, such as declining a request. */
  others: z.array(z.object({ label: z.string(), tool: z.string(), arguments: z.record(z.string(), z.unknown()) })).default([]),
  /** Something it depends on changed: the card prepares itself again. */
  outdated: z.boolean().optional(),
  state: z.enum(proposalStates),
  problem: z.string().optional(),
  summary: z.string().optional(),
  entryID: z.string().optional(),
  undoable: z.boolean().optional(),
});

export const attentionSchema = z.object({
  key: z.string(),
  title: z.string(),
  detail: z.string(),
  question: z.string(),
  tone: z.enum(tones),
  /** The screen where it can be done by hand. */
  view: z.string().optional(),
});

export const logEntrySchema = z.object({
  entryID: z.string(),
  at: z.string(),
  staffName: z.string(),
  title: z.string(),
  changes: z.array(z.object({ label: z.string(), before: z.string(), after: z.string() })),
  undoable: z.boolean(),
  undone: z.boolean(),
});

export const staffSessionSchema = z.object({ pass: z.string() });

export const publicRequestSchema = z.strictObject({
  requestID: z.uuid(),
  tool: z.string().max(64),
  arguments: z.record(z.string(), z.unknown()),
  contact: z.string().trim().max(200).default(""),
  locale: z.enum(["en", "fr"]).default("en"),
  /** The last request of this visitor for the same thing. Only the browser that sent it knows its ID. */
  previousID: z.uuid().optional(),
});

export type FieldValue = string | number;
export type ProposalField = z.infer<typeof proposalFieldSchema>;
export type Proposal = z.infer<typeof proposalSchema>;
export type Attention = z.infer<typeof attentionSchema>;
export type LogEntry = z.infer<typeof logEntrySchema>;
export type PublicRequest = z.input<typeof publicRequestSchema>;
export type Locale = "en" | "fr";
export type Tone = (typeof tones)[number];

/** The card that a public tool shows before anything leaves the panel. */
export interface RequestCard {
  title: string;
  /** An editable row stands for the argument of the same name. */
  rows: { label: string; value: string; name?: string; editable?: boolean; long?: boolean }[];
  confirm: string;
  contact?: { label: string; required: boolean };
}
