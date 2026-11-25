import pg from "pg";

const serverURL = "postgres://wisp:wisp@127.0.0.1:5441";
const databaseName = "wisp_embed_demo";

export async function recreateDemoDatabase(): Promise<string> {
  const client = new pg.Client({ connectionString: `${serverURL}/postgres` });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${databaseName}`);
  } finally {
    await client.end();
  }
  return `${serverURL}/${databaseName}`;
}
