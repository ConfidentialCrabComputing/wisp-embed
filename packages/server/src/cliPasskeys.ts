import { confirmed, readSettings, signerFrom } from "./cliSettings.js";
import type { CLIOutput, CLIValues } from "./cliSettings.js";
import { shown } from "./cliText.js";
import { listPasskeys, removePasskey } from "./passkeys.js";

function kindOf(backedUp: boolean): string {
  if (backedUp) {
    return "synced";
  }
  return "on one device";
}

export async function passkeysCommand(values: CLIValues, output: CLIOutput): Promise<number> {
  const settings = readSettings(values, output);
  const passkeys = await listPasskeys(signerFrom(settings, settings.privateKeyFile));
  if (passkeys.length === 0) {
    output.stderr("No passkey signs for this Organization.\n");
    return 0;
  }
  for (const passkey of passkeys) {
    output.stdout(
      `${passkey.credentialID}  ${shown(passkey.name)}  ${kindOf(passkey.backedUp)}  created ${passkey.createdAt}  last used ${passkey.lastUsedAt ?? "never"}\n`,
    );
  }
  return 0;
}

export async function removePasskeyCommand(credentialID: string | undefined, values: CLIValues, output: CLIOutput): Promise<number> {
  if (!credentialID) {
    throw new Error("Give the credential ID: embed-server remove-passkey <credentialID>");
  }
  const settings = readSettings(values, output);
  if (!(await confirmed(values, output, `Remove the passkey ${shown(credentialID)}? It can no longer sign. [y/N] `))) {
    output.stderr("Nothing changed.\n");
    return 1;
  }
  await removePasskey(signerFrom(settings, settings.privateKeyFile), credentialID);
  output.stderr("The passkey is removed.\n");
  return 0;
}
