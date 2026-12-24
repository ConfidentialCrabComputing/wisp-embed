export interface PhoneNumber {
  start: number;
  text: string;
  href: string;
}

const space = "[ \\u00a0\\u202f]";
const international = `\\+[1-9](?:(?:${space}?\\(0\\)${space}?|${space}|[.-])?\\d){7,16}`;
const grouped = `0[1-9]\\d{0,3}(?:(?:${space}\\d{2,4}){2,4}|(?:\\.\\d{2,4}){2,4}|(?:-\\d{2,4}){2,4})`;
const american = `(?:1[ .-])?(?:\\(\\d{3}\\) ?|\\d{3}[.-])\\d{3}[.-]\\d{4}`;
const compact = "0[1-9]\\d{8}";
const candidate = new RegExp(`(?<![\\w+.,/=#-])(?:${international}|${grouped}|${american}|${compact})(?!\\w|[.,/:-]\\d|${space}\\d)`, "g");

const otherReference = /(?:#|n[°º]|\b(?:no|ref|réf|référence|reference|order|commande|invoice|facture|ticket|sku|ean|isbn|lot|serial|série|dossier)\b\.?)\s*(?:number|numéro|n[°º]|no\.?)?\s*:?\s*$/i;
const callWord = /(?:t[ée]l|phone|call|appel|joign|mobile|☎|📞)[^.!?\n]{0,30}$/i;
const amount = /^\s?(?:[€$£%]|eur|usd|gbp|chf|euros?|dollars?|pounds?|km|cm|mm|kg|g|ml|px|mb|gb|hz)(?!\p{L})/iu;
const thousands = /^\+\d{1,3}(?:\D\d{3})+$/;
const fewestDigits = 9;
const mostDigits = 15;
const mostNationalDigits = 11;
const fewestAmongThousands = 11;
const comparedDigits = 9;
const contextCharacters = 60;

function digitsOf(text: string): string {
  return text.replaceAll("(0)", "").replaceAll(/\D/g, "");
}

function isPhone(text: string, before: string, after: string): boolean {
  const digits = digitsOf(text).length;
  if (digits < fewestDigits || digits > mostDigits || otherReference.test(before) || amount.test(after)) {
    return false;
  }
  if (text.startsWith("+")) {
    return digits >= fewestAmongThousands || !thousands.test(text);
  }
  return digits <= mostNationalDigits && (!/^\d+$/.test(text) || callWord.test(before));
}

/*
 * The phone numbers written in a text. A number counts when it starts with +
 * and a country code, or is grouped the way national numbers are. Ten digits
 * in one block count only after a word such as "call". Prices, dates, sizes
 * and what follows a word such as "order" do not count.
 */
export function phoneNumbersIn(text: string): PhoneNumber[] {
  return [...text.matchAll(candidate)].flatMap((found) => {
    const [written] = found;
    if (!isPhone(written, text.slice(Math.max(0, found.index - contextCharacters), found.index), text.slice(found.index + written.length))) {
      return [];
    }
    let href = `tel:${digitsOf(written)}`;
    if (written.startsWith("+")) {
      href = `tel:+${digitsOf(written)}`;
    }
    return [{ start: found.index, text: written, href }];
  });
}

/** The number to call from an answer: the first one in it that the End User did not write. */
export function numberToCall(answer: string, written: string[]): PhoneNumber | undefined {
  const ending = (number: PhoneNumber) => number.href.replaceAll(/\D/g, "").slice(-comparedDigits);
  const own = new Set(written.flatMap(phoneNumbersIn).map(ending));
  return phoneNumbersIn(answer).find((number) => !own.has(ending(number)));
}
