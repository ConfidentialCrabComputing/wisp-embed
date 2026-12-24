import { expect, it } from "vitest";
import { numberToCall, phoneNumbersIn } from "../src/panel/phoneNumbers.js";

const addresses = (text: string) => phoneNumbersIn(text).map((number) => number.href);

it.each([
  ["Call the clinic right now: **+33 2 61 91 04 20** — it is an emergency.", "tel:+33261910420"],
  ["+33 (0)2 61 91 04 20", "tel:+33261910420"],
  ["Call +33\u00a02\u00a061\u00a091\u00a004\u00a020.", "tel:+33261910420"],
  ["[Call us](tel:+33261910420)", "tel:+33261910420"],
  ["Appelez le 02 61 91 04 20, ouvert jusqu’à 19 h.", "tel:0261910420"],
  ["Tél. : 02.61.91.04.20", "tel:0261910420"],
  ["Appelez-nous au 0261910420", "tel:0261910420"],
  ["Ring 020 7946 0958 before noon", "tel:02079460958"],
  ["Our line is (415) 555-0132.", "tel:4155550132"],
  ["Madrid: +34 912 345 678", "tel:+34912345678"],
])("finds the number of %j", (text, href) => {
  expect(addresses(text)).toEqual([href]);
});

it.each([
  "It costs 1 290 000 € or €1,290.00.",
  "Sales grew by +10 000 000 € and +12 500 000 views.",
  "Back on 2026-12-27, 27/12/2026, 01.02.2026 or 01-02-2026 at 09:30.",
  "Your order #F8D45, order 0261910420 and commande n° 02 61 91 04 20.",
  "EAN 3614270123456, ISBN 0306406152, lot 0123 4567 8901.",
  "Reference: 415-555-0132",
  "Sizes 100 x 200 x 300 mm, 1920x1080, 35-50-85 mm, 0.25 kg.",
  "Between 10 and 20, 2024 2025 2026, 0800 1234.",
  "The code 0261910420 opens the door.",
  "https://shop.example/p/+33261910420 and /help/02-61-91-04-20",
])("finds none in %j", (text) => {
  expect(addresses(text)).toEqual([]);
});

it("offers the first number of the answer, never the one the End User wrote", () => {
  const answer = "We will call you back on +33 6 12 34 20 11. In a hurry, call 02 61 91 04 20.";
  expect(numberToCall(answer, ["my number is 06 12 34 20 11"])?.text).toBe("02 61 91 04 20");
  expect(numberToCall("We will call you on +33 6 12 34 20 11.", ["06 12 34 20 11"])).toBeUndefined();
});

it("stays quick on a long run of digits", () => {
  const started = performance.now();
  expect(addresses(`+${"1".repeat(20_000)} 0${"12 ".repeat(5_000)}`)).toEqual([]);
  expect(performance.now() - started).toBeLessThan(500);
});
