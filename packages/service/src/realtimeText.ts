const encoder = new TextEncoder();

export function utf8Length(text: string): number {
  return encoder.encode(text).byteLength;
}

/*
 * Cuts a dictation's text to fit roomBytes of UTF-8: unchanged when it fits,
 * else at the last word boundary of its language whose text fits, so a cut
 * never falls inside a word or a character. Reports whether the cut dropped a
 * word.
 */
export function fitToRoom(text: string, roomBytes: number, language: string): { text: string; cut: boolean } {
  if (utf8Length(text) <= roomBytes) {
    return { text, cut: false };
  }
  let end = 0;
  let bytes = 0;
  let cut = false;
  for (const { segment, index, isWordLike } of new Intl.Segmenter(language, { granularity: "word" }).segment(text)) {
    bytes += utf8Length(segment);
    if (bytes <= roomBytes) {
      end = index + segment.length;
    } else if (isWordLike) {
      cut = true;
      break;
    }
  }
  return { text: text.slice(0, end), cut };
}
