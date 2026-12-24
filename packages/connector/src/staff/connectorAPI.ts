import { z } from "zod";
import { staffHeader, staffRoutes } from "../connectorRoutes.js";
import { attentionSchema, logEntrySchema, proposalSchema, staffSessionSchema } from "../contract.js";
import type { Attention, FieldValue, LogEntry, Proposal } from "../contract.js";

export interface ConnectorAPI {
  session: () => Promise<string>;
  attention: () => Promise<Attention[]>;
  read: (tool: string, args: Record<string, unknown>) => Promise<unknown>;
  propose: (tool: string, args: Record<string, unknown>) => Promise<Proposal>;
  proposal: (proposalID: string) => Promise<Proposal>;
  apply: (proposalID: string, values: Record<string, FieldValue>) => Promise<Proposal>;
  refuse: (proposalID: string) => Promise<Proposal>;
  again: (proposalID: string) => Promise<Proposal>;
  log: () => Promise<LogEntry[]>;
  undo: (entryID: string) => Promise<LogEntry>;
}

export interface ConnectorConnection {
  base: string;
  headers?: Record<string, string>;
  /** The back office was disconnected while this page was open. */
  onGone?: () => void;
}

/** The back office answered and refused. Any other failure leaves the result unknown. */
export class ConnectorRefusal extends Error {}

const refusalSchema = z.object({ error: z.string().optional(), message: z.string().optional() });

export function createConnectorAPI({ base, headers, onGone }: ConnectorConnection): ConnectorAPI {
  const call = async <T>(method: "GET" | "POST", path: string, read: (body: unknown) => T, body?: object): Promise<T> => {
    const answer = await fetch(`${base}/${path}`, { method, headers: { "content-type": "application/json", [staffHeader]: "1", ...headers }, credentials: "same-origin", body: body && JSON.stringify(body) });
    const answered: unknown = await answer.json();
    if (!answer.ok) {
      const refusal = refusalSchema.safeParse(answered).data;
      if (answer.status === 410) {
        onGone?.();
      }
      if (answer.status >= 500) {
        throw new Error(refusal?.error ?? "failed");
      }
      throw new ConnectorRefusal(refusal?.error ?? refusal?.message ?? "refused");
    }
    return read(answered);
  };
  const one = (proposalID: string) => `${staffRoutes.proposals}/${encodeURIComponent(proposalID)}`;
  const proposal = (body: unknown) => proposalSchema.parse(body);
  return {
    session: async () => (await call("POST", staffRoutes.session, (body) => staffSessionSchema.parse(body), {})).pass,
    attention: async () => (await call("GET", staffRoutes.attention, (body) => z.object({ attention: z.array(attentionSchema) }).parse(body))).attention,
    read: (tool, args) => call("POST", `${staffRoutes.tools}/${encodeURIComponent(tool)}`, (body) => body, { arguments: args }),
    propose: (tool, args) => call("POST", staffRoutes.proposals, proposal, { tool, arguments: args }),
    proposal: (proposalID) => call("GET", one(proposalID), proposal),
    apply: (proposalID, values) => call("POST", `${one(proposalID)}/apply`, proposal, { values }),
    again: (proposalID) => call("POST", `${one(proposalID)}/again`, proposal, {}),
    refuse: (proposalID) => call("POST", `${one(proposalID)}/refuse`, proposal, {}),
    log: async () => (await call("GET", staffRoutes.log, (body) => z.object({ log: z.array(logEntrySchema) }).parse(body))).log,
    undo: (entryID) => call("POST", `${staffRoutes.log}/${encodeURIComponent(entryID)}/undo`, (body) => logEntrySchema.parse(body), {}),
  };
}
