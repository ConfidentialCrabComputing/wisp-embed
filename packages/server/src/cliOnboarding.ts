import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { confirmed, readSettings, signerFrom, storeRecoveryKey } from "./cliSettings.js";
import type { CLIOutput, CLIValues } from "./cliSettings.js";
import { defaultServiceURL } from "./cliUsage.js";
import { generateEnrollmentKeyPair } from "./enrollment.js";
import {
  decideMember,
  fingerprintOfPublicKey,
  generateAPIKeySecret,
  linkConsole,
  requestOrganization,
} from "./onboarding.js";
import { fillFile, reserveFile, writePrivateKey } from "./secretFiles.js";
import { publicKeyOf } from "./signedRequests.js";

interface InitFiles {
  enrollment: string;
  recovery: string;
  secret: string;
}

function writeSecret(path: string, content: string): void {
  fillFile(reserveFile(path), path, content);
}

/*
 * Creates the enrollment key, the recovery key and the API key secret
 * before anything is sent. The recovery private key leaves this folder at
 * once (see storeRecoveryKey); only its public key stays, for a retry. When
 * the enrollment key, that public key and the secret are already there, a
 * former run lost its answer: the same values are sent again and the service
 * answers with the same Organization. A partial set is refused.
 */
async function initValues(
  files: InitFiles,
  recoveryOut: string | boolean | undefined,
  output: CLIOutput,
): Promise<{ enrollmentPrivateKey: string; recoveryPublicKey: string; apiKeySecret: string }> {
  const present = [files.enrollment, files.recovery, files.secret].filter((path) => existsSync(path));
  if (present.length === 3) {
    return {
      enrollmentPrivateKey: readFileSync(files.enrollment, "utf8"),
      recoveryPublicKey: readFileSync(files.recovery, "utf8").trim(),
      apiKeySecret: readFileSync(files.secret, "utf8").trim(),
    };
  }
  if (present.length > 0) {
    throw new Error(`${present.join(", ")} already exist without the other init files. Move them away, or use another --directory.`);
  }
  const enrollment = generateEnrollmentKeyPair();
  const recovery = generateEnrollmentKeyPair();
  const apiKeySecret = generateAPIKeySecret();
  await storeRecoveryKey(recovery, recoveryOut, output);
  writePrivateKey(files.enrollment, enrollment.privateKey, enrollment.publicKey);
  writeSecret(files.recovery, `${recovery.publicKey}\n`);
  writeSecret(files.secret, apiKeySecret);
  return { enrollmentPrivateKey: enrollment.privateKey, recoveryPublicKey: recovery.publicKey, apiKeySecret };
}

export async function init(
  values: CLIValues,
  output: CLIOutput,
): Promise<number> {
  const name = values.name;
  if (typeof name !== "string") {
    throw new Error(
      'Give the Organization name: embed-server init --name "Acme"',
    );
  }
  const directory = String(values.directory ?? ".wisp-embed");
  const organizationFile = join(directory, "organization.json");
  if (existsSync(organizationFile)) {
    throw new Error(
      `${organizationFile} exists: this folder already holds an Organization`,
    );
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const files = {
    enrollment: join(directory, "enrollment-key.pem"),
    recovery: join(directory, "recovery-key.pub"),
    secret: join(directory, "api-key-secret"),
  };
  const keys = await initValues(files, values["recovery-out"], output);
  const serviceURL = String(values.service ?? defaultServiceURL);
  let verification: "off" | undefined;
  if (values.verification === "off") {
    verification = "off";
  }
  const enrollmentPublicKey = publicKeyOf(keys.enrollmentPrivateKey);
  output.stderr(
    `Enrollment key fingerprint: ${fingerprintOfPublicKey(enrollmentPublicKey)}\nSend this fingerprint to Wisp over a channel you trust. Wisp compares it before it approves.\n`,
  );
  const requested = await requestOrganization(
    { serviceURL, verification, fetch: output.fetch },
    {
      name,
      enrollmentPrivateKey: keys.enrollmentPrivateKey,
      enrollmentPublicKey,
      recoveryPublicKey: keys.recoveryPublicKey,
      apiKeySecret: keys.apiKeySecret,
    },
  );
  const apiKeyFile = join(directory, "api-key");
  writeSecret(apiKeyFile, `${requested.apiKey}\n`);
  writeSecret(
    organizationFile,
    `${JSON.stringify({ organizationID: requested.organizationID, serviceURL }, null, 2)}\n`,
  );
  unlinkSync(files.secret);
  output.stderr(
    [
      `Organization ${requested.organizationID} is requested. It waits for Wisp's approval.`,
      `The API key is in ${apiKeyFile}. It works once Wisp approves; until then the service answers 403 organizationPendingApproval.`,
      `Keep ${files.enrollment} on this machine: it approves keys and Members.`,
      "Keep the recovery private key offline: it replaces the enrollment key if you lose it.",
      "",
    ].join("\n"),
  );
  return 0;
}

export async function linkConsoleCommand(
  clerkOrganizationID: string | undefined,
  values: CLIValues,
  output: CLIOutput,
): Promise<number> {
  const memberUserID = values.member;
  if (!clerkOrganizationID || typeof memberUserID !== "string") {
    throw new Error(
      "Give both IDs: embed-server link-console <clerkOrganizationID> --member <clerkUserID>",
    );
  }
  const settings = readSettings(values, output);
  output.stderr(
    `Clerk Organization: ${clerkOrganizationID}\nFirst Member:       ${memberUserID} (Clerk user ID)\nThe link replaces any former link and its approved Members.\n`,
  );
  if (
    !(await confirmed(
      values,
      output,
      "Link this Clerk Organization and approve this Member? Only answer yes if the IDs are yours. [y/N] ",
    ))
  ) {
    output.stderr("Nothing changed.\n");
    return 1;
  }
  await linkConsole(signerFrom(settings, settings.privateKeyFile), {
    clerkOrganizationID,
    memberUserID,
  });
  output.stderr("The Console is linked. The Member can sign in now.\n");
  return 0;
}

export async function memberCommand(
  decision: "approve" | "remove",
  memberUserID: string | undefined,
  values: CLIValues,
  output: CLIOutput,
): Promise<number> {
  if (!memberUserID) {
    throw new Error(
      `Give the Clerk user ID: embed-server ${decision}-member <clerkUserID>`,
    );
  }
  const settings = readSettings(values, output);
  output.stderr(`Member: ${memberUserID} (Clerk user ID)\n`);
  if (
    !(await confirmed(
      values,
      output,
      `${decision} this Member? Only answer yes if you know who it is. [y/N] `,
    ))
  ) {
    output.stderr("Nothing changed.\n");
    return 1;
  }
  await decideMember(signerFrom(settings, settings.privateKeyFile), {
    memberUserID,
    decision,
  });
  let done = "The Member is approved.";
  if (decision === "remove") {
    done = "The Member is removed.";
  }
  output.stderr(`${done}\n`);
  return 0;
}
