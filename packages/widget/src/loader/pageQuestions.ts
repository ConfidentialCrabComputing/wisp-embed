import type { Locale } from "../shared/locale.js";
import { questionsOf } from "../shared/messages.js";

const questionsTag = 'meta[name="wisp-questions"]';

/** The questions a page suggests in its meta tag, from the one in the language of the panel when there are several; undefined without the tag or when it holds no list. */
export function taggedQuestions(locale: Locale): string[] | undefined {
  const tag = document.querySelector(`${questionsTag}[lang="${locale}"]`) ?? document.querySelector(questionsTag);
  const written = tag?.getAttribute("content");
  if (!written) {
    return undefined;
  }
  try {
    return questionsOf(JSON.parse(written));
  } catch {
    return undefined;
  }
}
