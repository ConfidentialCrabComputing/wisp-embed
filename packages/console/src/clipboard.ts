import { useState } from "react";

export function useCopy(value: string): { label: string; copy: () => Promise<void> } {
  const [label, setLabel] = useState("Copy");
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      setLabel("Copied");
    } catch {
      setLabel("Select and copy");
    }
  }
  return { label, copy };
}
