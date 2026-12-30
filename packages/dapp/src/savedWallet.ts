const savedKey = "wisp-dapp-wallet";

export function readSavedWallet(): string | undefined {
  try {
    return sessionStorage.getItem(savedKey) ?? undefined;
  } catch {
    return undefined;
  }
}

export function saveWallet(choice: string | undefined): void {
  try {
    if (choice === undefined) {
      sessionStorage.removeItem(savedKey);
      return;
    }
    sessionStorage.setItem(savedKey, choice);
  } catch {
    return;
  }
}
