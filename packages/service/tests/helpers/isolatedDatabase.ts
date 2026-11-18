import { randomBytes } from "node:crypto";
import pg from "pg";
import { databaseURL } from "./stack.js";

export interface IsolatedDatabase {
  url: string;
  create: () => Promise<void>;
  drop: () => Promise<void>;
}

export function isolatedDatabase(prefix: string): IsolatedDatabase {
  const admin = new pg.Pool({ connectionString: databaseURL, max: 1 });
  const name = `${prefix}_${randomBytes(6).toString("hex")}`;
  const url = new URL(databaseURL);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    create: async () => {
      await admin.query(`CREATE DATABASE ${name}`);
    },
    drop: async () => {
      for (let tries = 0; tries < 100; tries += 1) {
        const { rows } = await admin.query<{ open: number }>("SELECT count(*)::int AS open FROM pg_stat_activity WHERE datname = $1", [name]);
        if (rows[0]?.open === 0) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}
