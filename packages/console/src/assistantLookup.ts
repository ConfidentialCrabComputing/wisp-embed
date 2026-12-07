import { useEffect, useState } from "react";
import type { ManagementAPI } from "./managementAPI.js";
import { useRefreshEpoch } from "./refresh.js";

export type AssistantLookup =
  | { kind: "loading" }
  | { kind: "failed" }
  | {
      kind: "loaded";
      names: Map<string, string>;
      modelIDs: Map<string, string>;
    };

export function useAssistantLookup(api: ManagementAPI): AssistantLookup {
  const [lookup, setLookup] = useState<AssistantLookup>({ kind: "loading" });
  const epoch = useRefreshEpoch();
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
      const modelIDs = new Map(
        listed.value.map((assistant) => [
          assistant.assistantID,
          assistant.document.model,
        ]),
      );
      setLookup({ kind: "loaded", names, modelIDs });
    });
    return () => {
      live = false;
    };
  }, [api, epoch]);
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
