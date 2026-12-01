# Wisp Embed

Wisp Embed runs in a TEE. This repository is public so that anyone can read the
code, rebuild the service image and compare it with what the attestation reports.

## Packages

| Package | npm | Licence |
| --- | --- | --- |
| `packages/protocol` | `@usewisp/embed-protocol` | Apache-2.0 |
| `packages/sdk` | `@usewisp/embed-sdk` | Apache-2.0 |
| `packages/react` | `@usewisp/embed-react` | Apache-2.0 |
| `packages/server` | `@usewisp/embed-server` | Apache-2.0 |
| everything else (service, console, demo, evals, deploy) | not published | AGPL-3.0-only |

## Licence

The four published packages are licensed under Apache-2.0; each carries its own
`LICENSE`. The rest of the repository is licensed under AGPL-3.0-only, see
[`LICENSE`](LICENSE).

## Contributions

We do not accept external pull requests. Report security issues privately, see [`SECURITY.md`](SECURITY.md).
