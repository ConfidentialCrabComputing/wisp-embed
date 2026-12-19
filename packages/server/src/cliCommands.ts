import { existsSync, unlinkSync } from "node:fs";
import { parseArgs } from "node:util";
import type { PendingKey } from "@usewisp/embed-protocol/keyApproval";
import { createAssistantCommand, listAssistantsCommand, publicAccessCommand, readAssistantCommand } from "./cliAssistants.js";
import { init, linkConsoleCommand, memberCommand } from "./cliOnboarding.js";
import { passkeysCommand, removePasskeyCommand } from "./cliPasskeys.js";
import { confirmed, readSettings, signerFrom, storeRecoveryKey } from "./cliSettings.js";
import type { CLIOutput, CLIValues } from "./cliSettings.js";
import { shown } from "./cliText.js";
import { usage } from "./cliUsage.js";
import { generateEnrollmentKeyPair } from "./enrollment.js";
import { approvePendingKey, readPendingKey, rejectPendingKey, rotateEnrollmentKey } from "./keyApproval.js";
import { discardFile, fillFile, moveFile, reserveFile, writePrivateKey } from "./secretFiles.js";
import { KeyApprovalFailed, publicKeyOf } from "./signedRequests.js";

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
    reach = `these Assistants: ${pending.assistantIDs.map(shown).join(", ")}`;
  }
  return [
    `Key ID:        ${shown(pending.keyID)}`,
    `Name:          ${shown(pending.name)}`,
    `Reach:         ${reach}`,
    `Requested by:  ${shown(pending.createdByMember ?? "unknown")} (Clerk user ID)`,
    `Requested at:  ${shown(pending.createdAt)}`,
    `Expires at:    ${shown(pending.pendingUntil)}`,
  ].join("\n");
}

async function decide(
  action: "approve" | "reject",
  keyID: string | undefined,
  values: CLIValues,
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

async function setRecoveryKey(
  values: CLIValues,
  output: CLIOutput,
): Promise<number> {
  const settings = readSettings(values, output);
  const signer = signerFrom(settings, settings.privateKeyFile);
  const recovery = generateEnrollmentKeyPair();
  const out = await storeRecoveryKey(recovery, values.out, output);
  try {
    await rotateEnrollmentKey(signer, {
      signer: "enrollment",
      enrollmentPublicKey: publicKeyOf(signer.privateKey),
      recoveryPublicKey: recovery.publicKey,
      revokeAllKeys: false,
    });
  } catch (error) {
    if (out !== undefined && error instanceof KeyApprovalFailed && error.failure.failure === "refused") {
      unlinkSync(out);
    }
    throw error;
  }
  output.stderr("The recovery key is set. Keep its private key offline, away from the enrollment key.\n");
  return 0;
}

/*
 * Writes the new enrollment private key to a side file before the service
 * changes anything, and moves it in place only after the service accepted it,
 * so a failure at any step never leaves the Organization without a private
 * key on disk that matches the service. After a 4xx answer the service did not
 * replace the key, so the side file is removed; after a 5xx or a lost answer it
 * stays.
 */
async function rotate(
  values: CLIValues,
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
  let change = "Replace the enrollment key";
  if (revokeAllKeys) {
    change += " and revoke every API key";
  }
  if (role === "recovery") {
    change += ". With the recovery key, this also removes every passkey";
  }
  const question = `${change}? [y/N] `;
  if (!(await confirmed(values, output, question))) {
    output.stderr("Nothing changed.\n");
    return 1;
  }
  const nextFile = `${settings.privateKeyFile}.next`;
  if (existsSync(nextFile)) {
    const probe = `embed-server reject ${"k".repeat(22)} --private-key`;
    throw new Error(`${nextFile} exists: an earlier rotation may have reached the service. Run "${probe} ${nextFile}". If it answers 404 apiKeyNotFound or 403 organizationPendingApproval, the service holds this key: move it in place of ${settings.privateKeyFile}. Delete ${nextFile} only if it answers 401 unauthenticated while "${probe} ${settings.privateKeyFile}" answers 404 or 403. After any other answer, run the commands again later.`);
  }
  const next = generateEnrollmentKeyPair();
  writePrivateKey(nextFile, next.privateKey, next.publicKey);
  try {
    await rotateEnrollmentKey(signer, {
      signer: role,
      enrollmentPublicKey: next.publicKey,
      revokeAllKeys,
    });
  } catch (error) {
    if (error instanceof KeyApprovalFailed && error.failure.failure === "refused" && error.failure.httpStatus >= 400 && error.failure.httpStatus < 500) {
      unlinkSync(nextFile);
    }
    throw error;
  }
  moveFile(nextFile, settings.privateKeyFile);
  output.stderr(
    `The enrollment key is replaced. The new private key is in ${settings.privateKeyFile}.\n`,
  );
  if (role === "recovery") {
    output.stderr("Every passkey is removed. Add passkeys again with the new enrollment key.\n");
  }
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
      name: { type: "string" },
      member: { type: "string" },
      "recovery-out": { type: "string" },
      file: { type: "string" },
      access: { type: "string" },
      "api-key-file": { type: "string" },
      help: { type: "boolean" },
    },
  });
  const [command, argument] = positionals;
  try {
    if (values.yes === true && ["approve", "link-console", "approve-member", "restore-assistant"].includes(String(command))) {
      throw new Error(`${command} gives access, so it never takes --yes: read what you approve and answer the question.`);
    }
    if (command === "init") {
      return await init(values, output);
    }
    if (command === "link-console") {
      return await linkConsoleCommand(argument, values, output);
    }
    if (command === "approve-member" || command === "remove-member") {
      let decision: "approve" | "remove" = "approve";
      if (command === "remove-member") {
        decision = "remove";
      }
      return await memberCommand(decision, argument, values, output);
    }
    if (command === "approve" || command === "reject") {
      return await decide(command, argument, values, output);
    }
    if (command === "recovery-key") {
      return await setRecoveryKey(values, output);
    }
    if (command === "rotate") {
      return await rotate(values, output);
    }
    if (command === "passkeys") {
      return await passkeysCommand(values, output);
    }
    if (command === "remove-passkey") {
      return await removePasskeyCommand(argument, values, output);
    }
    if (command === "assistants") {
      return await listAssistantsCommand(values, output);
    }
    if (command === "assistant") {
      return await readAssistantCommand(argument, values, output);
    }
    if (command === "create-assistant") {
      return await createAssistantCommand(values, output);
    }
    if (command === "suspend-assistant" || command === "restore-assistant") {
      return await publicAccessCommand(command === "restore-assistant", argument, values, output);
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
