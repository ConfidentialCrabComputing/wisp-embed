import { expect, it } from "vitest";
import { dayOf, timeOf } from "../src/staff/typedDates.js";

const today = "2026-12-23";

it.each([
  ["2027-01-31", "2027-01-31"],
  ["30/12", "2026-12-30"],
  ["5/1", "2027-01-05"],
  ["31.01.27", "2027-01-31"],
  ["31/01/2027", "2027-01-31"],
  ["06/2028", "2028-06-30"],
  ["31/02", "31/02"],
  ["13/2028", "13/2028"],
  ["next week", "next week"],
  ["", ""],
])("reads the day %s as %s", (typed, read) => {
  expect(dayOf(typed, today)).toBe(read);
});

it.each([
  ["14:30", "14:30"],
  ["10h", "10:00"],
  ["9h30", "09:30"],
  ["9", "09:00"],
  ["25", "25"],
  ["noon", "noon"],
])("reads the time %s as %s", (typed, read) => {
  expect(timeOf(typed)).toBe(read);
});
