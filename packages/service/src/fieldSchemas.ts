import { z } from "zod";

export const uuidSchema = z.uuid().transform((value) => value.toLowerCase());

export function storedText(maxLength: number) {
  return z
    .string()
    .min(1)
    .max(maxLength)
    .refine((value) => !value.includes("\u0000"), { message: "Text cannot contain a NUL character" });
}

export const nameSchema = storedText(100);

const maxExternalIDCharacters = 256;

function externalIDSchema(name: string) {
  return z
    .string()
    .min(1)
    .refine((value) => [...value].length <= maxExternalIDCharacters, { message: `The ${name} is longer than ${maxExternalIDCharacters} characters` })
    .refine((value) => !/\p{Cs}/u.test(value), { message: `The ${name} is not well-formed Unicode` });
}

export const endUserIDSchema = externalIDSchema("End User ID");

export const usageGroupIDSchema = externalIDSchema("usage group ID");

export function isUnique(values: string[]): boolean {
  return new Set(values).size === values.length;
}

export function parseUUID(value: string): string | undefined {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    return undefined;
  }
  return parsed.data;
}
