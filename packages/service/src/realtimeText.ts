const encoder = new TextEncoder();

export function utf8Length(text: string): number {
  return encoder.encode(text).byteLength;
}

/*
 * Cuts a dictation's text to fit roomBytes of UTF-8: unchanged when it fits,
 * else at the last word boundary of its language whose text fits, so a cut
 * never falls inside a word or a character. Reports whether it cut.
 */
export function fitToRoom(text: string, roomBytes: number, language: string): { text: string; cut: boolean } {
  if (utf8Length(text) <= roomBytes) {
    return { text, cut: false };
  }
  let end = 0;
  let bytes = 0;
  for (const { segment, index } of new Intl.Segmenter(language, { granularity: "word" }).segment(text)) {
    bytes += utf8Length(segment);
    if (bytes > roomBytes) {
      break;
    }
    end = index + segment.length;
  }
  return { text: text.slice(0, end), cut: true };
}
