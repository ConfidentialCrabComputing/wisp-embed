import pg from "pg";
import { vi } from "vitest";
import type { Queryable } from "../../src/database.js";

function base64Forms(bytes: Buffer): string[] {
  return [0, 1, 2].flatMap((offset) => {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64");
    const determined = encoded.slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6));
    return [determined, determined.replace(/\+/g, "-").replace(/\//g, "_")];
  });
}

function contains(value: unknown, marker: string | Buffer): boolean {
  if (typeof value === "string" && typeof marker === "string") {
    return value.includes(marker);
  }
  if (typeof value === "string") {
    return base64Forms(Buffer.from(marker)).some((form) => value.includes(form));
  }
  if (Buffer.isBuffer(value)) {
    return value.includes(Buffer.from(marker));
  }
  if (Array.isArray(value)) {
    return value.some((item) => contains(item, marker));
  }
  if (value !== null && typeof value === "object") {
    return Object.values(value).some((item) => contains(item, marker));
  }
  return false;
}

export async function sweep(database: pg.Pool, markers: (string | Buffer)[]): Promise<string[]> {
  const { rows: tables } = await database.query<{ name: string }>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
  );
  const hits: string[] = [];
  for (const table of tables) {
    const { rows } = await database.query<{ row: string }>(`SELECT row_to_json(t)::text AS row FROM ${table.name} t`);
    for (const marker of markers) {
      const bytes = Buffer.from(marker);
      const forms = [bytes.toString("hex"), ...base64Forms(bytes)];
      let label = bytes.toString("hex");
      if (typeof marker === "string") {
        forms.push(marker);
        label = marker;
      }
      if (rows.some((row) => forms.some((form) => row.row.includes(form)))) {
        hits.push(`${table.name}: ${label}`);
      }
    }
  }
  return hits;
}

export function recordQueries(): { hits: <T extends string | Buffer>(markers: T[]) => T[]; restore: () => void } {
  const spy = vi.spyOn(pg.Client.prototype, "query");
  const calls = () => spy.mock.calls as unknown[][];
  return {
    hits: (markers) => markers.filter((marker) => calls().some((call) => contains(call, marker))),
    restore: () => spy.mockRestore(),
  };
}

export async function lastMessageAt(database: pg.Pool, conversationID: string): Promise<number> {
  const { rows } = await database.query<{ at: Date }>("SELECT last_message_at AS at FROM conversations WHERE conversation_id = $1", [conversationID]);
  return rows[0]?.at.getTime() ?? 0;
}

export function queriesThrough(database: pg.Pool, before: (text: string, values: unknown[]) => Promise<void> | void, after: (result: pg.QueryResult) => pg.QueryResult = (result) => result): Queryable & Pick<pg.Pool, "connect"> {
  return {
    query: (async (text: string, values: unknown[]) => {
      await before(text, values);
      return after(await database.query(text, values));
    }) as Queryable["query"],
    connect: database.connect.bind(database) as pg.Pool["connect"],
  };
}
