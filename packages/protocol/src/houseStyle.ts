import { z } from "zod";

export const houseStylePath = "/v1/house-style";

const text = (maximum: number) => z
  .string()
  .trim()
  .max(maximum)
  .refine((value) => !value.includes("\u0000"), { message: "Text cannot contain a NUL character" });

function isWebAddress(value: string): boolean {
  return value === "" || (URL.canParse(value) && new URL(value).protocol === "https:");
}

export const madeBySchema = z.object({ name: z.string(), address: z.string() });

export type MadeBy = z.output<typeof madeBySchema>;

export const houseStyleSchema = z.strictObject({
  name: text(40).refine((value) => !/[\r\n]/.test(value), { message: "Write it on one line" }),
  address: text(300).refine(isWebAddress, { message: "Write an address that starts with https://" }),
  visitorRules: text(4000),
  staffRules: text(4000),
  siteTokensPerMonth: z.int().min(1).max(1_000_000_000_000).nullable(),
  modelAssistantID: z.uuid().nullable(),
  siteColors: z.boolean(),
});

export type HouseStyle = z.output<typeof houseStyleSchema>;

export const emptyHouseStyle: HouseStyle = { name: "", address: "", visitorRules: "", staffRules: "", siteTokensPerMonth: null, modelAssistantID: null, siteColors: true };

export const storedHouseStyleSchema = z.object({ houseStyle: houseStyleSchema, updatedAt: z.string().nullable() });

export type StoredHouseStyle = z.output<typeof storedHouseStyleSchema>;

export const houseStyleWriteSchema = z.strictObject({ houseStyle: houseStyleSchema, ifUpdatedAt: z.iso.datetime().nullable() });
