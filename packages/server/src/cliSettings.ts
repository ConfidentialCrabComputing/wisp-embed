import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultServiceURL } from "./cliUsage.js";
import { writePrivateKey } from "./secretFiles.js";
import type { SignerOptions } from "./signedRequests.js";

export type CLIValues = Record<string, string | boolean | undefined>;

export interface CLIOutput {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  confirm: (question: string) => Promise<boolean>;
  fetch?: typeof fetch;
}


export interface Settings {
  connection: Omit<SignerOptions, "privateKey">;
  directory: string;
  privateKeyFile: string;
}

export interface Connection {
  directory: string;
  organizationID: string | boolean | undefined;
  serviceURL: string;
  verification: "off" | undefined;
  fetch: typeof fetch | undefined;
}

export function readConnection(
  values: CLIValues,
  output: CLIOutput,
): Connection {
  const directory = String(values.directory ?? ".wisp-embed");
  const configFile = join(directory, "organization.json");
  let config: { organizationID?: string; serviceURL?: string } = {};
  if (existsSync(configFile)) {
    config = JSON.parse(readFileSync(configFile, "utf8")) as typeof config;
  }
  let verification: "off" | undefined;
  if (values.verification === "off") {
    verification = "off";
  }
  return {
    directory,
    organizationID: values.organization ?? config.organizationID,
    serviceURL: String(values.service ?? config.serviceURL ?? defaultServiceURL),
    verification,
    fetch: output.fetch,
  };
}

export function readSettings(
  values: CLIValues,
  output: CLIOutput,
): Settings {
  const { directory, organizationID, serviceURL, verification, fetch } = readConnection(values, output);
  if (typeof organizationID !== "string") {
    throw new Error(
      "Give the Organization ID with --organization, or put it in organization.json",
    );
  }
  const privateKeyFile = String(
    values["private-key"] ?? join(directory, "enrollment-key.pem"),
  );
  return {
    directory,
    privateKeyFile,
    connection: {
      serviceURL,
      organizationID,
      verification,
      fetch,
    },
  };
}

export function signerFrom(settings: Settings, privateKeyFile: string): SignerOptions {
  return { ...settings.connection, privateKey: readFileSync(privateKeyFile, "utf8") };
}

export async function confirmed(
  values: CLIValues,
  output: CLIOutput,
  question: string,
): Promise<boolean> {
  if (values.yes === true) {
    return true;
  }
  return output.confirm(question);
}

/*
 * Keeps the recovery private key away from the enrollment key: it goes to
 * the file the admin names, or it is printed once and the admin confirms
 * that they stored it offline. The confirmation never takes --yes, so no
 * copied command can skip it. Nothing is sent before it.
 */
export async function storeRecoveryKey(recovery: { privateKey: string; publicKey: string }, out: string | boolean | undefined, output: CLIOutput): Promise<string | undefined> {
  if (typeof out === "string") {
    writePrivateKey(out, recovery.privateKey, recovery.publicKey);
    return out;
  }
  output.stdout(recovery.privateKey);
  if (!(await output.confirm("Did you store the recovery private key above offline, away from the enrollment key? [y/N] "))) {
    throw new Error("Nothing was sent. Run the command again and store the recovery private key it prints.");
  }
  return undefined;
}
