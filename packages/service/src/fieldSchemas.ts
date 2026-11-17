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
