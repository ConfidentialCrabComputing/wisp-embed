const reservedTagNames = ["system-reminder", "third-party-content"] as const;

const invisibleRanges: readonly (readonly [number, number])[] = [
  [0x0000, 0x0008],
  [0x000b, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x061c, 0x061c],
  [0x180e, 0x180e],
  [0x200b, 0x200b],
  [0x200e, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
  [0xe0000, 0xe007f],
];

const flagBase = "\u{1f3f4}";
const flagTagSequence = "\\u{1f3f4}[\\u{e0030}-\\u{e0039}\\u{e0061}-\\u{e007a}]{1,6}\\u{e007f}";
const invisible = new RegExp(`${flagTagSequence}|[${invisibleRanges.map(([from, to]) => `\\u{${from.toString(16)}}-\\u{${to.toString(16)}}`).join("")}]`, "gu");

const joiners = "[\\u200c\\u200d]*";
const namePattern = reservedTagNames.map((name) => [...name].join(joiners)).join("|");
const reservedTag = new RegExp(`<[\\s/\\u200c\\u200d]*(?:${namePattern})\\b[^<>]{0,200}>`, "gi");
const reservedTagOpener = new RegExp(`<[\\s/\\u200c\\u200d]*(?:${namePattern})\\b`, "i");
const maxStripPasses = 8;

/*
 * Removes the characters that never render (C0 and C1 controls but tab and
 * newline, bidirectional marks and overrides, zero-width spaces, the Tags
 * block), keeping the zero-width joiner and non-joiner that emoji and several
 * scripts are written with, and keeping emoji flag tag sequences whole.
 * Vendored from the Runtime's invisible-characters.ts.
 */
function stripInvisibleCharacters(text: string): string {
  return text.replace(invisible, (match) => {
    if (match.startsWith(flagBase)) {
      return match;
    }
    return "";
  });
}

/*
 * Neutralizes every reserved tag, open or close and with joiners between its
 * letters, by dropping only its brackets, until nothing changes or after 8
 * passes, since a nested tag reassembles one layer per pass. A reserved-tag
 * opener that survives (a deeper nest, a tag padded past the bound, an
 * unclosed one) turns the whole text into bracketless text. Vendored from the
 * Runtime's reserved-tags.ts, whose bounds keep it linear.
 */
function stripReservedTags(text: string): string {
  let stripped = text;
  for (let pass = 0; pass < maxStripPasses; pass += 1) {
    const next = stripped.replace(reservedTag, (match) => match.slice(1, -1));
    if (next === stripped) {
      break;
    }
    stripped = next;
  }
  if (reservedTagOpener.test(stripped)) {
    return stripped.replace(/[<>]/g, "");
  }
  return stripped;
}

export function sanitizeUntrustedText(text: string): string {
  return stripReservedTags(stripInvisibleCharacters(text));
}

export const thirdPartyOpening = "<third-party-content>";

export const thirdPartyClosing = "</third-party-content>";

export function frameThirdParty(text: string): string {
  return `${thirdPartyOpening}\n${sanitizeUntrustedText(text)}\n${thirdPartyClosing}`;
}
