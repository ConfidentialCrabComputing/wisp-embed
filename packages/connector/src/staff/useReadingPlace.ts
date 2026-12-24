import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { tabMemory } from "@wisp-embed/widget/tabMemory";

const placeKey = "wispStaffPlace";
const roomAbove = 20;

/*
 * Where the Conversation is read. The last question goes to the top, with
 * the room below it for the cards and the answer, so that nothing moves once
 * it can be read. Scrolling by hand ends that until the next question. A page
 * that loads again, as after an approval in WordPress, comes back to the
 * place that was left.
 */
export function useReadingPlace(scroll: RefObject<HTMLDivElement | null>, conversationID: string | undefined, lastQuestion: string | undefined) {
  const placedAt = useRef<number | undefined>(undefined);
  const [left] = useState(() => tabMemory.read(placeKey)?.split(" "));
  const wanted = useRef(left);
  const known = useRef(conversationID);
  known.current = conversationID;
  useLayoutEffect(() => {
    placedAt.current = undefined;
  }, [lastQuestion]);
  const place = () => {
    const box = scroll.current;
    const question = [...(box?.querySelectorAll(".messages > .user") ?? [])].at(-1);
    const list = question?.parentElement;
    if (!box || !question || !list || (placedAt.current !== undefined && Math.abs(box.scrollTop - placedAt.current) > 2)) {
      return;
    }
    const above = question.getBoundingClientRect().top - list.getBoundingClientRect().top;
    list.style.minHeight = `${above + box.clientHeight - 2 * roomAbove}px`;
    if (wanted.current?.[0] === known.current) {
      box.scrollTop = Number(wanted.current?.[1]);
    } else {
      box.scrollTop += question.getBoundingClientRect().top - box.getBoundingClientRect().top - roomAbove;
    }
    placedAt.current = box.scrollTop;
  };
  useEffect(() => {
    const list = scroll.current?.querySelector(".messages");
    const observer = new ResizeObserver(place);
    if (list) {
      observer.observe(list);
    }
    const note = () => tabMemory.write(placeKey, `${known.current} ${Math.round(scroll.current?.scrollTop ?? 0)}`);
    window.addEventListener("pagehide", note);
    return () => {
      observer.disconnect();
      window.removeEventListener("pagehide", note);
    };
  }, []);
  const forgetPlace = () => {
    wanted.current = undefined;
  };
  return { place, forgetPlace };
}
