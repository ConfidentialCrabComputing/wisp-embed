import { houseStylePath, storedHouseStyleSchema } from "@usewisp/embed-protocol/houseStyle";
import type { HouseStyle, StoredHouseStyle } from "@usewisp/embed-protocol/houseStyle";
import { limitRequestPath } from "@usewisp/embed-protocol/selfService";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import type { Outcome } from "./managementAPI.js";

export interface HouseStyleAPI {
  readHouseStyle: () => Promise<Outcome<StoredHouseStyle>>;
  writeHouseStyle: (houseStyle: HouseStyle, ifUpdatedAt: string | null) => Promise<Outcome<StoredHouseStyle>>;
  requestHigherLimit: () => Promise<Outcome<void>>;
}

type Call = <T>(request: ManagementRequest, read: (body: unknown) => T, expectsBody?: boolean) => Promise<Outcome<T>>;

export function houseStyleAPI(call: Call): HouseStyleAPI {
  const stored = (body: unknown) => storedHouseStyleSchema.parse(body);
  return {
    readHouseStyle: () => call({ method: "GET", path: houseStylePath }, stored),
    writeHouseStyle: (houseStyle, ifUpdatedAt) => call({ method: "PUT", path: houseStylePath, body: { houseStyle, ifUpdatedAt } }, stored),
    requestHigherLimit: () => call({ method: "POST", path: limitRequestPath }, () => undefined, false),
  };
}
