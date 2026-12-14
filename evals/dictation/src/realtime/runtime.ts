import { execFileSync } from "node:child_process";

const supportedNode = [
  { major: 22, minor: 23, patch: 4 },
  { major: 24, minor: 22, patch: 1 },
  { major: 26, minor: 12, patch: 1 },
];

function parts(version: string): number[] {
  return version.replace(/^v/, "").split(/[.+-]/).slice(0, 3).map(Number);
}

/*
 * tinfoil 2.1.0 pins its realtime WebSocket only on the Node lines its
 * engines name, built with OpenSSL 3.5 or later for the X25519MLKEM768 key
 * exchange. Returns the reason a runtime cannot open one, or undefined.
 */
export function pinnedRuntimeProblem(nodeVersion: string, opensslVersion: string): string | undefined {
  const [major = 0, minor = 0, patch = 0] = parts(nodeVersion);
  const line = supportedNode.find((entry) => entry.major === major) ?? supportedNode.find((entry) => major > 26 && entry.major === 26);
  const supported = line !== undefined && (major > line.major || minor > line.minor || (minor === line.minor && patch >= line.patch));
  if (!supported) {
    return `Node ${nodeVersion} is outside tinfoil's engines (^22.23.4, ^24.22.1, >=26.12.1)`;
  }
  const [sslMajor = 0, sslMinor = 0] = parts(opensslVersion);
  if (sslMajor < 3 || (sslMajor === 3 && sslMinor < 5)) {
    return `Node ${nodeVersion} is built with OpenSSL ${opensslVersion}; a pinned realtime WebSocket needs OpenSSL 3.5 or later`;
  }
  return undefined;
}

export function toolVersion(command: string, args: string[]): string {
  try {
    return execFileSync(command, args, { encoding: "utf8" }).split("\n")[0]?.trim() ?? "unknown";
  } catch {
    return "unavailable";
  }
}

function gitStatus(directory: string, args: string[]): string {
  return execFileSync("git", ["-C", directory, "status", "--porcelain", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/*
 * Tells whether a run would not match its recorded commit: a tracked file
 * changed anywhere in the repository, or a new file sits in the package
 * outside results/. Untracked files elsewhere in the repository do not
 * count. A git failure throws instead of reading as dirty.
 */
export function worktreeDirty(directory: string): boolean {
  return gitStatus(directory, ["--untracked-files=no", "--", ":(top)"]) !== "" || gitStatus(directory, ["--", ".", ":(exclude)results"]) !== "";
}

export function tinfoilKey(env: NodeJS.ProcessEnv, nodeVersion: string, opensslVersion: string): string {
  const problem = pinnedRuntimeProblem(nodeVersion, opensslVersion);
  if (problem) {
    throw new Error(`${problem}. Run with a supported Node, for example PATH=$HOME/.nvm/versions/node/v24.24.0/bin:$PATH`);
  }
  const apiKey = env.TINFOIL_API_KEY;
  if (!apiKey) {
    throw new Error("Set TINFOIL_API_KEY");
  }
  return apiKey;
}
