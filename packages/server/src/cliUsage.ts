export const defaultServiceURL = "https://api.embed.usewisp.io";

export const usage = `Usage: embed-server <command> [options]

Commands:
  approve <keyID>   Approve a key a Member requested in the Console, and print its secret.
  reject <keyID>    Reject a key a Member requested in the Console.
  recovery-key      Set the Organization's recovery key. Its private key goes to a new file first.
  rotate            Replace the enrollment key. Sign with --recovery-private-key if the enrollment key is lost.

Options:
  --directory <path>             Folder with enrollment-key.pem and organization.json (default .wisp-embed)
  --organization <ID>            Organization ID (default: organization.json)
  --private-key <file>           Enrollment private key (default: <directory>/enrollment-key.pem)
  --service <URL>                Service URL (default: organization.json, then ${defaultServiceURL})
  --out <file>                   approve: write the secret to this new file instead of printing it
                                 recovery-key: the new file for the recovery private key (default: <directory>/recovery-key.pem)
  --recovery-private-key <file>  rotate: sign with the recovery key
  --revoke-all                   rotate: revoke every API key in the same step
  --yes                          Do not ask for confirmation
  --verification off             Only for a service on localhost
`;
