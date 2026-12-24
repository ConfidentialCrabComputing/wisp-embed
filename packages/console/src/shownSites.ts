import { useEffect, useState } from "react";
import { z } from "zod";
import { useRefreshEpoch } from "./refresh.js";

const shownSchema = z.object({ shown: z.boolean() });
const patience = 2_500;

/*
 * Asks the shops whether their visitors see the Assistant. The WordPress
 * extension first shows it to the people of the shop only, and the service
 * does not know it. A site without the extension, or one that does not
 * answer, stays unknown.
 */
async function readShown(siteOrigin: string): Promise<boolean | undefined> {
  try {
    const answer = await fetch(`${siteOrigin}/wp-json/wisp/v1/shown`, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(patience) });
    return shownSchema.safeParse(await answer.json()).data?.shown;
  } catch {
    return undefined;
  }
}

/** What the shops with the WordPress extension answer, by address, and undefined until all had the time to answer. */
export function useShops(siteOrigins: string[]): Map<string, boolean> | undefined {
  const [shops, setShops] = useState<Map<string, boolean>>();
  const epoch = useRefreshEpoch();
  const asked = [...new Set(siteOrigins)].sort().join(" ");
  useEffect(() => {
    let live = true;
    const origins = asked.split(" ").filter((origin) => origin !== "");
    void Promise.all(origins.map(readShown)).then((answers) => {
      if (live) {
        setShops(new Map(origins.flatMap((origin, index) => (answers[index] === undefined && []) || [[origin, answers[index] === true] as const])));
      }
    });
    return () => {
      live = false;
    };
  }, [asked, epoch]);
  return shops;
}

/** The sites whose visitors do not see the Assistant yet, although it is on. */
export function hiddenAmong(shops: Map<string, boolean> | undefined): Set<string> {
  return new Set([...(shops ?? [])].flatMap(([origin, isShown]) => (!isShown && [origin]) || []));
}
