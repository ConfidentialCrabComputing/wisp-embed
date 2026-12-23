export const defaultServiceURL = "https://api.embed.usewisp.io";

export const usage = `Usage: embed-server <command> [options]

Commands:
  init --name <name>        Create the enrollment key, the recovery key and the first API key on this
                            machine, and ask Wisp for an Organization. Ends without waiting for Wisp.
  link-console <clerkOrganizationID> --member <clerkUserID>
                            Link a Clerk Organization to the Console, and approve its first Member.
  approve-member <clerkUserID>  Let a Member of the linked Clerk Organization use the Console.
  remove-member <clerkUserID>   Stop a Member from using the Console.
  approve <keyID>   Approve a key a Member requested in the Console, and print its secret.
  reject <keyID>    Reject a key a Member requested in the Console.
  recovery-key      Set the Organization's recovery key. Its private key goes to a new file first.
  rotate            Replace the enrollment key. Sign with --recovery-private-key if the enrollment key is lost.
                    With the recovery key, it also removes every passkey.
  passkeys          List the passkeys that sign Console actions for this Organization.
  remove-passkey <credentialID>  Remove a passkey, so it can no longer sign.
  assistants        List the Assistants, with their access mode and public access.
  assistant <assistantID>   Print an Assistant as JSON.
  create-assistant --file <document.json> [--access endUser|browserKey|noBackend]
                    Create an Assistant and print its ID. One without a backend starts with
                    public access suspended: turn it on with restore-assistant.
  suspend-assistant <assistantID>  Stop new Session Tokens and new Turns of an Assistant without a backend.
                    Conversations stay, and a running Turn can still be stopped.
  restore-assistant <assistantID>  Turn public access on again.

Options:
  --directory <path>             Folder with enrollment-key.pem and organization.json (default .wisp-embed)
  --organization <ID>            Organization ID (default: organization.json)
  --private-key <file>           Enrollment private key (default: <directory>/enrollment-key.pem)
  --service <URL>                Service URL (default: organization.json, then ${defaultServiceURL})
  --recovery-out <file>          init: write the recovery private key to this new file instead of printing it
  --out <file>                   approve: write the secret to this new file instead of printing it
                                 recovery-key: the new file for the recovery private key (default: <directory>/recovery-key.pem)
  --recovery-private-key <file>  rotate: sign with the recovery key
  --revoke-all                   rotate: revoke every API key in the same step
  --api-key-file <file>          Assistant commands: the API key (default: <directory>/api-key)
  --file <file>                  create-assistant: the Assistant document, as JSON
  --access endUser|browserKey|noBackend
                                 create-assistant: the access mode, which cannot change later
  --yes                          Do not ask for confirmation (refused by approve, link-console, approve-member and restore-assistant)
  --verification off             Only for a service on localhost
`;
