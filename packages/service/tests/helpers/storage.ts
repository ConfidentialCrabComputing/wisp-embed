import pg from "pg";
import { vi } from "vitest";

function base64Forms(bytes: Buffer): string[] {
  return [0, 1, 2].flatMap((offset) => {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64");
    const determined = encoded.slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6));
    return [determined, determined.replace(/\+/g, "-").replace(/\//g, "_")];
  });
}

function contains(value: unknown, marker: string): boolean {
  if (typeof value === "string") {
    return value.includes(marker);
  }
  if (Buffer.isBuffer(value)) {
    return value.includes(Buffer.from(marker, "utf8"));
  }
  if (Array.isArray(value)) {
    return value.some((item) => contains(item, marker));
  }
  if (value !== null && typeof value === "object") {
    return Object.values(value).some((item) => contains(item, marker));
  }
  return false;
}

export async function sweep(database: pg.Pool, markers: string[]): Promise<string[]> {
  const { rows: tables } = await database.query<{ name: string }>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
  );
  const hits: string[] = [];
  for (const table of tables) {
    const { rows } = await database.query<{ row: string }>(`SELECT row_to_json(t)::text AS row FROM ${table.name} t`);
    for (const marker of markers) {
      const bytes = Buffer.from(marker, "utf8");
      const forms = [marker, bytes.toString("hex"), ...base64Forms(bytes)];
      if (rows.some((row) => forms.some((form) => row.row.includes(form)))) {
        hits.push(`${table.name}: ${marker}`);
      }
    }
  }
  return hits;
}

export function recordQueries(): { hits: (markers: string[]) => string[]; restore: () => void } {
  const spy = vi.spyOn(pg.Client.prototype, "query");
  const calls = () => spy.mock.calls as unknown[][];
  return {
    hits: (markers) => markers.filter((marker) => calls().some((call) => contains(call, marker))),
    restore: () => spy.mockRestore(),
  };
}
