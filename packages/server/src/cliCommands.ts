import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { PendingKey } from "@usewisp/embed-protocol/keyApproval";
import { generateEnrollmentKeyPair } from "./enrollment.js";
import {
  approvePendingKey,
  KeyApprovalFailed,
  publicKeyOf,
  readPendingKey,
  rejectPendingKey,
  rotateEnrollmentKey,
} from "./keyApproval.js";
import type { SignerOptions } from "./keyApproval.js";
import { defaultServiceURL, usage } from "./cliUsage.js";
import { discardFile, fillFile, moveFile, reserveFile, writePrivateKey } from "./secretFiles.js";


export interface CLIOutput {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  confirm: (question: string) => Promise<boolean>;
  fetch?: typeof fetch;
}


interface Settings {
  connection: Omit<SignerOptions, "privateKey">;
  directory: string;
  privateKeyFile: string;
}

function readSettings(
  values: Record<string, string | boolean | undefined>,
  output: CLIOutput,
): Settings {
  const directory = String(values.directory ?? ".wisp-embed");
  const configFile = join(directory, "organization.json");
  let config: { organizationID?: string; serviceURL?: string } = {};
  if (existsSync(configFile)) {
    config = JSON.parse(readFileSync(configFile, "utf8")) as typeof config;
  }
  const organizationID = values.organization ?? config.organizationID;
  if (typeof organizationID !== "string") {
    throw new Error(
      "Give the Organization ID with --organization, or put it in organization.json",
    );
  }
  const privateKeyFile = String(
    values["private-key"] ?? join(directory, "enrollment-key.pem"),
  );
  let verification: "off" | undefined;
  if (values.verification === "off") {
    verification = "off";
  }
  return {
    directory,
    privateKeyFile,
    connection: {
      serviceURL: String(
        values.service ?? config.serviceURL ?? defaultServiceURL,
      ),
      organizationID,
      verification,
      fetch: output.fetch,
    },
  };
}

function signerFrom(settings: Settings, privateKeyFile: string): SignerOptions {
  return { ...settings.connection, privateKey: readFileSync(privateKeyFile, "utf8") };
}

async function intoFile<T>(path: string, work: () => Promise<T>, secretOf: (result: T) => string): Promise<T> {
  const descriptor = reserveFile(path);
  let result: T;
  try {
    result = await work();
  } catch (error) {
    discardFile(descriptor, path);
    throw error;
  }
  fillFile(descriptor, path, secretOf(result));
  return result;
}

function describe(pending: PendingKey): string {
  let reach = "every Assistant (full access)";
  if (pending.assistantIDs !== null) {
    reach = `these Assistants: ${pending.assistantIDs.join(", ")}`;
  }
  return [
    `Key ID:        ${pending.keyID}`,
    `Name:          ${pending.name}`,
    `Reach:         ${reach}`,
    `Requested by:  ${pending.createdByMember ?? "unknown"} (Clerk user ID)`,
    `Requested at:  ${pending.createdAt}`,
    `Expires at:    ${pending.pendingUntil}`,
  ].join("\n");
}

async function confirmed(
  values: Record<string, string | boolean | undefined>,
  output: CLIOutput,
  question: string,
): Promise<boolean> {
  if (values.yes === true) {
    return true;
  }
  return output.confirm(question);
}

async function decide(
  action: "approve" | "reject",
  keyID: string | undefined,
  values: Record<string, string | boolean | undefined>,
  output: CLIOutput,
): Promise<number> {
  if (!keyID) {
    throw new Error(`Give the key ID: embed-server ${action} <keyID>`);
  }
  const out = values.out;
  if (typeof out === "string" && existsSync(out)) {
    throw new Error(`${out} already exists`);
  }
  const settings = readSettings(values, output);
  const signer = signerFrom(settings, settings.privateKeyFile);
  const pending = await readPendingKey(signer, keyID);
  output.stderr(`${describe(pending)}\n`);
  if (
    !(await confirmed(
      values,
      output,
      `${action} this key? Only answer yes if you know who requested it. [y/N] `,
    ))
  ) {
    output.stderr("Nothing changed.\n");
    return 1;
  }
  if (action === "reject") {
    await rejectPendingKey(signer, pending);
    output.stderr("The key is rejected.\n");
    return 0;
  }
  if (typeof out === "string") {
    await intoFile(out, () => approvePendingKey(signer, pending), (approved) => `${approved.key}\n`);
    output.stderr(
      `The key is active. Its secret is in ${out}. Wisp and the Console never saw it.\n`,
    );
    return 0;
  }
  const approved = await approvePendingKey(signer, pending);
  output.stderr(
    "The key is active. Its secret is below; store it now, it is not shown again.\n",
  );
  output.stdout(`${approved.key}\n`);
  return 0;
}

/*
 * Writes and syncs the recovery private key to a new file before the service
 * stores its public key, and removes the file only when the service refused,
 * so a lost answer never leaves a recovery key set whose private key is gone.
 */
async function setRecoveryKey(
  values: Record<string, string | boolean | undefined>,
  output: CLIOutput,
): Promise<number> {
  const settings = readSettings(values, output);
  const signer = signerFrom(settings, settings.privateKeyFile);
  const out = String(values.out ?? join(settings.directory, "recovery-key.pem"));
  const recovery = generateEnrollmentKeyPair();
  writePrivateKey(out, recovery.privateKey, recovery.publicKey);
  try {
    await rotateEnrollmentKey(signer, {
      signer: "enrollment",
      enrollmentPublicKey: publicKeyOf(signer.privateKey),
      recoveryPublicKey: recovery.publicKey,
      revokeAllKeys: false,
    });
  } catch (error) {
    if (error instanceof KeyApprovalFailed && error.failure.failure === "refused") {
      unlinkSync(out);
    }
    throw error;
  }
  output.stderr(
    `The recovery key is set. Its private key is in ${out}. Move it offline now, away from the enrollment key.\n`,
  );
  return 0;
}

/*
 * Writes the new enrollment private key to a side file before the service
 * changes anything, and moves it in place only after the service accepted it,
 * so a failure at any step never leaves the Organization without a private
 * key on disk that matches the service.
 */
async function rotate(
  values: Record<string, string | boolean | undefined>,
  output: CLIOutput,
): Promise<number> {
  const settings = readSettings(values, output);
  let signerFile = settings.privateKeyFile;
  let role: "enrollment" | "recovery" = "enrollment";
  const recoveryFile = values["recovery-private-key"];
  if (typeof recoveryFile === "string") {
    signerFile = recoveryFile;
    role = "recovery";
  }
  const signer = signerFrom(settings, signerFile);
  const revokeAllKeys = values["revoke-all"] === true;
  let question = "Replace the enrollment key? [y/N] ";
  if (revokeAllKeys) {
    question = "Replace the enrollment key and revoke every API key? [y/N] ";
  }
  if (!(await confirmed(values, output, question))) {
    output.stderr("Nothing changed.\n");
    return 1;
  }
  const nextFile = `${settings.privateKeyFile}.next`;
  if (existsSync(nextFile)) {
    throw new Error(`${nextFile} exists: an earlier rotation may have reached the service. Try a command with --private-key ${nextFile} first; move it in place if it works, delete it if the service refuses it.`);
  }
  const next = generateEnrollmentKeyPair();
  writePrivateKey(nextFile, next.privateKey, next.publicKey);
  await rotateEnrollmentKey(signer, {
    signer: role,
    enrollmentPublicKey: next.publicKey,
    revokeAllKeys,
  });
  moveFile(nextFile, settings.privateKeyFile);
  output.stderr(
    `The enrollment key is replaced. The new private key is in ${settings.privateKeyFile}.\n`,
  );
  return 0;
}

export async function runCLI(
  argv: string[],
  output: CLIOutput,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      directory: { type: "string" },
      organization: { type: "string" },
      "private-key": { type: "string" },
      service: { type: "string" },
      out: { type: "string" },
      "recovery-private-key": { type: "string" },
      "revoke-all": { type: "boolean" },
      yes: { type: "boolean" },
      verification: { type: "string" },
      help: { type: "boolean" },
    },
  });
  const [command, keyID] = positionals;
  try {
    if (command === "approve" || command === "reject") {
      return await decide(command, keyID, values, output);
    }
    if (command === "recovery-key") {
      return await setRecoveryKey(values, output);
    }
    if (command === "rotate") {
      return await rotate(values, output);
    }
    output.stdout(usage);
    if (values.help === true) {
      return 0;
    }
    return 2;
  } catch (error) {
    let message = String(error);
    if (error instanceof Error) {
      message = error.message;
    }
    if (
      error instanceof KeyApprovalFailed &&
      error.failure.failure === "refused"
    ) {
      message = `${message} (${error.failure.error})`;
    }
    output.stderr(`Error: ${message}\n`);
    return 1;
  }
}
