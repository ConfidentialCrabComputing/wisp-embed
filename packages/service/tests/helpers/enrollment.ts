import { createPrivateKey, randomBytes, sign } from "node:crypto";
import { enrollmentPurpose } from "@usewisp/embed-protocol/enrollment";
import type pg from "pg";
import { lengthPrefixed } from "../../src/rootKey.js";

export interface SignOptions {
  organizationID: string;
  signedOrganizationID?: string;
  purpose?: string;
  timestamp?: number;
  name?: string;
}

export interface EnrollmentKeyRow {
  publicKey: Buffer;
  binding: Buffer;
}

export function signedEnrollment(privateKey: string, options: SignOptions): Record<string, unknown> {
  const requestID = randomBytes(32);
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  const message = lengthPrefixed([options.purpose ?? enrollmentPurpose, options.signedOrganizationID ?? options.organizationID, requestID, String(timestamp), options.name ?? ""]);
  const body: Record<string, unknown> = { organizationID: options.organizationID, requestID: requestID.toString("base64url"), timestamp, signature: sign(null, message, createPrivateKey(privateKey)).toString("base64url") };
  if (options.name !== undefined) {
    body.name = options.name;
  }
  return body;
}

export async function enrollmentKeyRow(database: pg.Pool, organizationID: string): Promise<EnrollmentKeyRow> {
  const { rows } = await database.query<EnrollmentKeyRow>('SELECT enrollment_public_key AS "publicKey", enrollment_binding AS "binding" FROM organizations WHERE organization_id = $1', [organizationID]);
  const [row] = rows;
  if (!row) {
    throw new Error("The Organization has no row");
  }
  return row;
}

export async function setEnrollmentKeyRow(database: pg.Pool, organizationID: string, row: EnrollmentKeyRow): Promise<void> {
  await database.query("UPDATE organizations SET enrollment_public_key = $2, enrollment_binding = $3 WHERE organization_id = $1", [organizationID, row.publicKey, row.binding]);
}
