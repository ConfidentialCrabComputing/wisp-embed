import { emptyHouseStyle, houseStyleSchema } from "@usewisp/embed-protocol/houseStyle";
import type { HouseStyle, MadeBy, StoredHouseStyle } from "@usewisp/embed-protocol/houseStyle";
import type { Queryable } from "./database.js";
import { houseStyleData } from "./recordData.js";
import type { Keyring } from "./rootKey.js";
import { openJSON, sealJSON } from "./sealedBox.js";

interface HouseStyleRow {
  document: Buffer;
  updated_at: Date;
}

function stored(keyring: Keyring, organizationID: string, row: HouseStyleRow): StoredHouseStyle {
  return { houseStyle: openJSON(keyring.organizationKey(organizationID), row.document, houseStyleData(organizationID), houseStyleSchema), updatedAt: row.updated_at.toISOString() };
}

export async function readHouseStyle(db: Queryable, keyring: Keyring, organizationID: string): Promise<StoredHouseStyle> {
  const { rows } = await db.query<HouseStyleRow>("SELECT document, updated_at FROM house_styles WHERE organization_id = $1", [organizationID]);
  return rows.map((row) => stored(keyring, organizationID, row))[0] ?? { houseStyle: emptyHouseStyle, updatedAt: null };
}

/** Writes the House Style only over the version that the Member read: the one with that updatedAt, or none at all. */
export async function writeHouseStyle(db: Queryable, keyring: Keyring, organizationID: string, houseStyle: HouseStyle, ifUpdatedAt: string | null): Promise<StoredHouseStyle | undefined> {
  const sealed = sealJSON(keyring.organizationKey(organizationID), houseStyle, houseStyleData(organizationID));
  if (ifUpdatedAt === null) {
    const { rows } = await db.query<HouseStyleRow>("INSERT INTO house_styles (organization_id, document) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING document, updated_at", [organizationID, sealed]);
    return rows.map((row) => stored(keyring, organizationID, row))[0];
  }
  const { rows } = await db.query<HouseStyleRow>(
    "UPDATE house_styles SET document = $2, updated_at = greatest(now(), date_trunc('milliseconds', updated_at) + interval '1 millisecond') WHERE organization_id = $1 AND date_trunc('milliseconds', updated_at) = $3::timestamptz RETURNING document, updated_at",
    [organizationID, sealed, ifUpdatedAt],
  );
  return rows.map((row) => stored(keyring, organizationID, row))[0];
}

/** Who made the sites of this Organization, when it says so. */
export async function readMadeBy(db: Queryable, keyring: Keyring, organizationID: string): Promise<MadeBy | null> {
  const { name, address } = (await readHouseStyle(db, keyring, organizationID)).houseStyle;
  if (name === "") {
    return null;
  }
  return { name, address };
}
