import { useEffect, useState } from "react";
import type { ManagementAPI } from "./managementAPI.js";

export type AssistantLookup =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "loaded"; names: Map<string, string> };

export function useAssistantLookup(api: ManagementAPI): AssistantLookup {
  const [lookup, setLookup] = useState<AssistantLookup>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    void api.listAssistants().then((listed) => {
      if (!live) {
        return;
      }
      if (listed.kind !== "ok") {
        setLookup({ kind: "failed" });
        return;
      }
      const names = new Map(
        listed.value.map((assistant) => [
          assistant.assistantID,
          assistant.document.name,
        ]),
      );
      setLookup({ kind: "loaded", names });
    });
    return () => {
      live = false;
    };
  }, [api]);
  return lookup;
}

export function assistantName(
  lookup: AssistantLookup,
  assistantID: string,
): string {
  if (lookup.kind === "loading") {
    return "Loading the Assistant name…";
  }
  if (lookup.kind === "failed") {
    return `Assistant ${assistantID} (name not loaded)`;
  }
  return lookup.names.get(assistantID) ?? "Deleted Assistant";
}
