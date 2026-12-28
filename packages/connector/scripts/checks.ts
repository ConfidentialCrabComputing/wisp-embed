let failures = 0;

export function finish(): void {
  process.exitCode = Math.min(failures, 1);
}

export function check(name: string, passed: boolean, detail: unknown = ""): void {
  let mark = "ok  ";
  if (!passed) {
    mark = "FAIL";
    failures += 1;
  }
  process.stdout.write(`${mark} ${name} ${String(detail)}\n`);
}
