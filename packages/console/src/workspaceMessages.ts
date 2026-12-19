const refusalMessages: Record<string, string> = {
  unauthenticated:
    "Your sign-in could not be verified for this Organization. Sign in again, or ask Wisp to link this Organization.",
  forbidden: "Your sign-in cannot do this.",
  assistantNotFound: "This Assistant no longer exists in this Organization.",
  memberAuthUnavailable:
    "Sign-in verification is unavailable right now. Try again shortly.",
  credentialUnavailable:
    "Your sign-in session could not provide a credential. Sign in again.",
  attestationFailed:
    "The service could not prove it runs the expected code. Nothing was sent.",
  accessModeImmutable:
    "The access mode is set when the Assistant is created and cannot change. Create another Assistant to use the other mode.",
};

export function refusalMessage(outcome: {
  status: number;
  error: string;
}): string {
  return (
    refusalMessages[outcome.error] ??
    `The service refused the request (${outcome.error}).`
  );
}

export const uncertainCreate =
  "We could not confirm whether the Assistant was created. The list was reloaded: check it, then choose New Assistant if you still need to create it.";
export const unlistedAfterUncertainCreate =
  "We could not confirm whether the Assistant was created, and the list could not be reloaded. Reload the page and check the list before you create it again.";
export const uncertainPublicAccess =
  "We could not confirm whether public access changed, and the Assistant could not be read again. Select it in the list to reload it before you try again.";
export const uncertainSave =
  "We could not confirm whether your changes were saved. The Assistant was reloaded from the service: review it before you save again.";
export const unreadableAfterUncertainSave =
  "We could not confirm whether your changes were saved, and the Assistant could not be reloaded. Select it in the list to reload it before you save again.";
