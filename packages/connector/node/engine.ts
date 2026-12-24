import { createHash, randomUUID } from "node:crypto";
import { maxFieldCharacters } from "../src/contract.js";
import type { FieldValue, Locale, LogEntry, Proposal, ProposalField, PublicRequest, RequestCard } from "../src/contract.js";
import type { OfficeState, OfficeView } from "../src/office/view.js";
import { amountOf, amountText, BusinessRefusal } from "./business.js";
import type { Arguments, Asked, Business, Cell, Collections, PreparedChange, StaffMember, StoredRecord, Values, Write } from "./business.js";

const undoTool = "undoChange";
const activityShown = 30;

/** What a change is about: the IDs in its arguments. Two cards with one subject would undo each other. */
const subjectOf = (args: Arguments) => Object.entries(args).filter(([name, value]) => name.endsWith("ID") && value !== "").map(([name, value]) => `${name}=${String(value)}`).sort().join("&");

interface StoredProposal extends Proposal {
  arguments: Arguments;
  versions: Record<string, Cell>;
  createdAt: number;
}

interface Inverse {
  collection: string;
  recordID: string;
  version: number;
  before: Record<string, Cell> | null;
}

interface StoredEntry extends LogEntry {
  tool: string;
  inverse: Inverse[];
}

export interface EngineState {
  data: Collections;
  proposals: StoredProposal[];
  log: StoredEntry[];
  requests: Record<string, { digest: string; done: string }>;
}

export interface Engine {
  data: () => Collections;
  read: (tool: string, args: Arguments) => unknown;
  propose: (tool: string, args: Arguments, staff: StaffMember) => Proposal;
  proposal: (proposalID: string, staff: StaffMember) => Proposal;
  apply: (proposalID: string, values: Record<string, unknown>, staff: StaffMember) => Proposal;
  refuse: (proposalID: string, staff: StaffMember) => Proposal;
  undo: (entryID: string, staff: StaffMember) => LogEntry;
  publicRead: (tool: string, args: Arguments) => unknown;
  /** Prepares a change that went out of date again, from the data as it is now. */
  again: (proposalID: string, staff: StaffMember) => Proposal;
  publicCard: (tool: string, args: Arguments, asked?: Partial<Asked>) => RequestCard;
  publicRequest: (request: PublicRequest) => string;
  /** Takes in what changed outside of this back office. work edits the data and gives one line per change for the log. */
  merge: (author: string, work: (data: Collections) => (string | { title: string; author: string })[]) => void;
  snapshot: () => EngineState;
  restore: (state: EngineState) => void;
  office: (staff: StaffMember) => Omit<OfficeState, "business">;
  reset: () => void;
}

const maxKept = 300;
const maxRequestsKept = 10_000;
const proposalLifetimeMs = 24 * 60 * 60 * 1000;
const contactPattern = /^(?:[^\s@]+@[^\s@]+\.[^\s@]+|\+?[\d .()-]{8,20})$/;

const nobody: Asked = { requestID: "", previousID: "", locale: "en" satisfies Locale };

const keyOf = (collection: string, recordID: string) => `${collection}/${recordID}`;

function shown(field: ProposalField, value: FieldValue | null): string {
  if (value === null || value === "") {
    return "—";
  }
  const option = field.options?.find((entry) => entry.value === value);
  return [option?.label ?? String(value), field.unit].filter(Boolean).join(" ");
}

function isFinal({ final = false }: PreparedChange, values: Values): boolean {
  if (typeof final === "function") {
    return final(values);
  }
  return final;
}

function isDate(value: unknown): boolean {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
}

function checkedValue(field: ProposalField, typed: unknown): FieldValue {
  if (!field.editable) {
    return field.value;
  }
  if (field.tick) {
    if (typed === "" || (typed === undefined && field.tick === "out")) {
      return "";
    }
    return field.value;
  }
  const given = typed ?? field.value;
  if (field.kind === "number") {
    const number = Number(given);
    if (!/^\d+$/.test(String(given)) || number < (field.minimum ?? 0) || number > (field.maximum ?? 1_000_000)) {
      throw new BusinessRefusal(`${field.label}: ${field.minimum ?? 0} to ${field.maximum ?? 1_000_000}`);
    }
    return number;
  }
  if (field.kind === "price") {
    return amountText(amountOf(field.label, given));
  }
  if (field.optional && given === "") {
    return "";
  }
  if (field.kind === "date" && !isDate(given)) {
    throw new BusinessRefusal(`${field.label}: write the date as 2027-01-31`);
  }
  if (typeof given !== "string" || given.trim() === "") {
    throw new BusinessRefusal(`${field.label}: fill this in`);
  }
  if (given.length > maxFieldCharacters) {
    throw new BusinessRefusal(`${field.label}: ${maxFieldCharacters} characters at most`);
  }
  if (field.options && !field.options.some((entry) => entry.value === given)) {
    throw new BusinessRefusal(`${field.label}: check this value`);
  }
  return given.trim();
}

/*
 * Runs one business on its records. Every change, from the Assistant or from
 * a button of the back office, is first a stored proposal. Approving it
 * prepares the same change again from the current records and compares their
 * versions with the ones the card was made from, so a card never overwrites
 * something newer. A decided proposal answers its first outcome again. All
 * steps are synchronous, so two approvals can never cross. save runs after
 * each change.
 */
export function createEngine(business: Business, state: EngineState | undefined, save: (state: EngineState) => void, now: () => Date = () => new Date()): Engine {
  const fresh = (): EngineState => ({ data: business.seed(now()), proposals: [], log: [], requests: {} });
  let current = state ?? fresh();

  const recordOf = (collection: string, recordID: string): StoredRecord | undefined => current.data[collection]?.find((row) => row.recordID === recordID);

  const versionsOf = (prepared: PreparedChange) => Object.fromEntries(
      prepared.reads.map(({ collection, recordID, fields }): [string, Cell] => {
        const record = recordOf(collection, recordID);
        if (record && fields) {
          return [keyOf(collection, recordID), JSON.stringify(fields.map((field) => record[field]))];
        }
        return [keyOf(collection, recordID), record?.version ?? 0];
      }),
    );

  /** The card that takes back one line of the activity log. Approving it runs the undo of that line. */
  const undoing = (args: Arguments): PreparedChange => {
    const entry = current.log.find((logged) => logged.entryID === args.entryID);
    if (!entry || entry.undone || !entry.undoable) {
      throw new BusinessRefusal("This cannot be taken back. Read the activity for what can.");
    }
    return {
      title: `Take back: ${entry.title}`,
      about: entry.changes.map((change) => ({ label: change.label, value: `${change.after} → ${change.before}` })),
      fields: [],
      outcomes: [{ key: "undo", label: "Take it back" }],
      reads: [],
      writes: () => [],
      summary: () => `Undone: ${entry.title}`,
    };
  };
  const prepare = (tool: string, args: Arguments): PreparedChange => {
    if (tool === undoTool) {
      return undoing(args);
    }
    const change = Object.hasOwn(business.changes, tool) && business.changes[tool];
    if (!change) {
      throw new BusinessRefusal(`No change named ${tool}`);
    }
    return change(current.data, args);
  };

  const write = (writes: Write[]): Inverse[] =>
    writes.map((entry) => {
      const collection = (current.data[entry.collection] ??= []);
      if ("create" in entry) {
        collection.unshift({ ...entry.create, version: 1 });
        return { collection: entry.collection, recordID: entry.create.recordID, version: 1, before: null };
      }
      const record = recordOf(entry.collection, entry.recordID);
      if (!record) {
        throw new BusinessRefusal(`No record ${entry.recordID}`);
      }
      const before = Object.fromEntries(Object.keys(entry.changes).map((name) => [name, record[name] ?? null]));
      Object.assign(record, entry.changes);
      record.version += 1;
      return { collection: entry.collection, recordID: entry.recordID, version: record.version, before };
    });

  const kept = (proposalID: string): StoredProposal => {
    const found = current.proposals.find((proposal) => proposal.proposalID === proposalID);
    if (!found) {
      throw new BusinessRefusal("proposalNotFound");
    }
    return found;
  };

  const publicOf = ({ arguments: _arguments, versions: _versions, createdAt: _createdAt, ...proposal }: StoredProposal): Proposal => proposal;
  const isUnchanged = (entry: StoredEntry) => entry.inverse.every((inverse) => recordOf(inverse.collection, inverse.recordID)?.version === inverse.version);
  const entryOf = (stored: StoredEntry): LogEntry => {
    const { inverse: _inverse, tool: _tool, ...entry } = stored;
    return { ...entry, undoable: entry.undoable && (entry.undone || isUnchanged(stored)) };
  };
  /** Whether the card would come out differently now, so that it can be prepared again before a person presses it. */
  const isOutdated = (proposal: StoredProposal): boolean => {
    if (proposal.state !== "waiting" || proposal.tool === undoTool) {
      return false;
    }
    try {
      return JSON.stringify(versionsOf(prepare(proposal.tool, proposal.arguments))) !== JSON.stringify(proposal.versions);
    } catch (error) {
      if (error instanceof BusinessRefusal) {
        return true;
      }
      throw error;
    }
  };
  const isLive = (proposal: StoredProposal) => proposal.state === "waiting" && now().getTime() - proposal.createdAt <= proposalLifetimeMs;

  /* Runs one change and stores it. When it fails, or cannot be stored, everything is as before. */
  const stored = <T>(work: () => T): T => {
    const before = structuredClone(current);
    try {
      const result = work();
      const recent = new Set(current.proposals.slice(-maxKept));
      current.proposals = current.proposals.filter((proposal) => recent.has(proposal) || isLive(proposal));
      current.log = current.log.slice(0, maxKept);
      save(current);
      return result;
    } catch (error) {
      current = before;
      throw error;
    }
  };

  const named = <T>(entries: Record<string, T>, tool: string): T => {
    const found = entries[tool];
    if (!Object.hasOwn(entries, tool) || found === undefined) {
      throw new BusinessRefusal(`No tool named ${tool}`);
    }
    return found;
  };

  const whoCan = (tool: string) => business.staff.filter((member) => !member.without?.includes(tool)).map((member) => member.name).join(" or ");
  const mustHave = (staff: StaffMember, tool: string) => {
    if (staff.without?.includes(tool)) {
      throw new BusinessRefusal(`Your role does not allow this change. Ask ${whoCan(tool)}.`);
    }
  };
  /* Marks the actions that this person has no right to, so that the screen says so before the click. */
  const viewsFor = (staff: StaffMember): OfficeView[] =>
    JSON.parse(JSON.stringify(business.views(current.data)), (_key, value: unknown) => {
      if (typeof value === "object" && value !== null && "tool" in value && staff.without?.includes(String(value.tool))) {
        return { ...value, cannot: `Only ${whoCan(String(value.tool))} can do this.` };
      }
      return value;
    }) as OfficeView[];

  const propose = (tool: string, args: Arguments, staff: StaffMember): Proposal => {
    mustHave(staff, tool);
    if (tool === undoTool) {
      mustHave(staff, current.log.find((entry) => entry.entryID === args.entryID)?.tool ?? tool);
    }
    const prepared = prepare(tool, args);
    const subject = subjectOf(args);
    const { title, note = "", fields, about = [], outcomes = [], total, usual, others = [] } = prepared;
    const proposal: StoredProposal = { proposalID: randomUUID(), tool, title, note, about, fields, outcomes, total, usual, others, state: "waiting", arguments: args, versions: versionsOf(prepared), createdAt: now().getTime() };
    return stored(() => {
      for (const former of current.proposals.filter((entry) => entry.state === "waiting" && entry.tool === tool && subject !== "" && subjectOf(entry.arguments) === subject)) {
        former.state = "replaced";
      }
      current.proposals.push(proposal);
      return publicOf(proposal);
    });
  };

  const undo = (entryID: string, staff: StaffMember): LogEntry =>
    stored(() => {
      const entry = current.log.find((logged) => logged.entryID === entryID);
      if (!entry) {
        throw new BusinessRefusal("entryNotFound");
      }
      mustHave(staff, entry.tool);
      if (entry.undone || !entry.undoable) {
        return entryOf(entry);
      }
      if (!isUnchanged(entry)) {
        throw new BusinessRefusal("changedSince");
      }
      for (const inverse of [...entry.inverse].reverse()) {
        const record = recordOf(inverse.collection, inverse.recordID);
        if (inverse.before && record) {
          Object.assign(record, inverse.before);
          record.version += 1;
        } else {
          current.data[inverse.collection] = (current.data[inverse.collection] ?? []).filter((row) => row.recordID !== inverse.recordID);
        }
      }
      business.invariant?.(current.data);
      entry.undone = true;
      current.log.unshift({ entryID: randomUUID(), at: now().toISOString(), staffName: staff.name, title: `Undone: ${entry.title}`, changes: entry.changes.map(({ label, before, after }) => ({ label, before: after, after: before })), undoable: false, undone: false, tool: entry.tool, inverse: [] });
      return entryOf(entry);
    });

  return {
    data: () => current.data,
    read: (tool, args) => {
      if (tool === "readActivity") {
        return { activity: current.log.slice(0, activityShown).map((entry) => ({ entryID: entry.entryID, what: entry.title, who: entry.staffName, at: entry.at, canBeTakenBack: entryOf(entry).undoable && !entry.undone })) };
      }
      return named(business.reads, tool)(current.data, args);
    },
    propose,
    again: (proposalID, staff) => {
      const old = kept(proposalID);
      return propose(old.tool, old.arguments, staff);
    },
    proposal: (proposalID, staff) => {
      const proposal = kept(proposalID);
      mustHave(staff, proposal.tool);
      return { ...publicOf(proposal), outdated: isOutdated(proposal) };
    },
    apply: (proposalID, given, staff) => {
      const asked = kept(proposalID);
      if (asked.tool === undoTool && asked.state === "waiting") {
        const { title } = undo(String(asked.arguments.entryID), staff);
        return stored(() => publicOf(Object.assign(kept(proposalID), { state: "applied", summary: `Undone: ${title}`, undoable: false })));
      }
      return stored(() => {
        const proposal = kept(proposalID);
        mustHave(staff, proposal.tool);
        if (proposal.state !== "waiting") {
          return publicOf(proposal);
        }
        const typed: Values = Object.fromEntries(proposal.fields.map((field) => [field.name, checkedValue(field, given[field.name])]));
        const [only, ...rest] = proposal.outcomes;
        const outcome = proposal.outcomes.find((entry) => entry.key === given.outcome);
        if (rest.length > 0 && !outcome) {
          throw new BusinessRefusal(`Choose one: ${proposal.outcomes.map((entry) => entry.label).join(", ")}.`);
        }
        const chosen = outcome ?? only;
        if (chosen) {
          typed.outcome = chosen.key;
        }
        let prepared: PreparedChange | undefined;
        try {
          prepared = prepare(proposal.tool, proposal.arguments);
        } catch (error) {
          if (!(error instanceof BusinessRefusal)) {
            throw error;
          }
        }
        if (!isLive(proposal) || !prepared || JSON.stringify(versionsOf(prepared)) !== JSON.stringify(proposal.versions)) {
          proposal.state = "stale";
          return publicOf(proposal);
        }
        const values = prepared.agreed?.(typed) ?? typed;
        const summary = prepared.summary(values);
        const inverse = write(prepared.writes(values));
        business.invariant?.(current.data);
        const entryID = randomUUID();
        const changes = proposal.fields.filter((field) => field.kind !== "longText" && !(field.tick && values[field.name] === "") && (field.before ?? "") !== values[field.name]).map((field) => ({ label: field.label, before: shown(field, field.before), after: shown(field, values[field.name] ?? null) }));
        current.log.unshift({ entryID, at: now().toISOString(), staffName: staff.name, title: summary, changes, undoable: inverse.length > 0 && !isFinal(prepared, values), undone: false, tool: proposal.tool, inverse });
        Object.assign(proposal, { state: "applied", summary, entryID, undoable: current.log[0]?.undoable });
        proposal.fields = proposal.fields.map((field) => ({ ...field, value: values[field.name] ?? field.value }));
        return publicOf(proposal);
      });
    },
    refuse: (proposalID, staff) =>
      stored(() => {
        const proposal = kept(proposalID);
        mustHave(staff, proposal.tool);
        if (proposal.state === "waiting") {
          proposal.state = "refused";
        }
        return publicOf(proposal);
      }),
    undo,
    publicRead: (tool, args) => named(business.publicReads, tool)(current.data, args),
    publicCard: (tool, args, asked = {}) => named(business.publicRequests, tool)(current.data, args, { ...nobody, ...asked }).card,
    publicRequest: (request) => {
      const digest = createHash("sha256").update(JSON.stringify([request.tool, request.arguments, request.contact ?? ""])).digest("base64url");
      const known = current.requests[request.requestID];
      if (known) {
        if (known.digest !== digest) {
          throw new BusinessRefusal("requestReused");
        }
        return known.done;
      }
      const prepared = named(business.publicRequests, request.tool)(current.data, request.arguments, { requestID: request.requestID, previousID: request.previousID ?? "", locale: request.locale ?? "en" });
      const { contact } = prepared.card;
      const given = request.contact ?? "";
      if (contact && (contact.required || given !== "") && !contactPattern.test(given)) {
        throw new BusinessRefusal("contactNeeded");
      }
      return stored(() => {
        write(prepared.writes(given, request.requestID));
        business.invariant?.(current.data);
        if (prepared.news) {
          current.log.unshift({ entryID: randomUUID(), at: now().toISOString(), staffName: "The site", title: prepared.news, changes: [], undoable: false, undone: false, tool: "site", inverse: [] });
        }
        current.requests = Object.fromEntries([...Object.entries(current.requests), [request.requestID, { digest, done: prepared.done }] as const].slice(-maxRequestsKept));
        return prepared.done;
      });
    },
    merge: (author, work) => {
      stored(() => {
        for (const line of work(current.data)) {
          let entry = { title: String(line), author };
          if (typeof line !== "string") {
            entry = line;
          }
          current.log.unshift({ entryID: randomUUID(), at: now().toISOString(), staffName: entry.author, title: entry.title, changes: [], undoable: false, undone: false, tool: "merge", inverse: [] });
        }
      });
    },
    snapshot: () => structuredClone(current),
    restore: (before) => {
      current = before;
      save(current);
    },
    office: (staff) => ({ staff: { staffID: staff.staffID, name: staff.name, role: staff.role }, views: viewsFor(staff), attention: business.attention(current.data), log: current.log.map(entryOf) }),
    reset: () => {
      current = fresh();
      save(current);
    },
  };
}
