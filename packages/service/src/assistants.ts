export interface Assistant {
  assistantID: string;
  prompt: string;
}

export const preconfiguredAssistant: Assistant = {
  assistantID: "skeleton",
  prompt: "You are a helpful assistant embedded in a web application. Reply in the language of the user's message.",
};

export function findAssistant(assistantID: string): Assistant | undefined {
  if (assistantID === preconfiguredAssistant.assistantID) {
    return preconfiguredAssistant;
  }
  return undefined;
}
