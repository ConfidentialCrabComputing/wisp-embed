import { realtimeLanguages } from "@usewisp/embed-protocol/realtimeDictation";

const languageNames = new Intl.DisplayNames(["en"], { type: "language" });

const measuredLanguages = new Intl.ListFormat("en", { type: "conjunction" }).format(realtimeLanguages.map((code) => languageNames.of(code) ?? code));

export const realtimeText = `Works in ${measuredLanguages}. Audio goes through Tinfoil's router, which wisp-proxy attests, to a model enclave that wisp-proxy does not attest. Once the service accepts a realtime dictation, it does not fall back to a clip.`;
