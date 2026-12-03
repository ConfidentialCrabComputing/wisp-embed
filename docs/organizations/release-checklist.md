---
sidebar_label: "Release checklist"
description: "The checks Wisp runs before publishing these pages and after every deploy that changes what they describe."
---

# Release checklist for the Organization docs

Run before publishing [guarantee.md](guarantee.md), [integration-requirements.md](integration-requirements.md), [quick-start.md](quick-start.md) or [agent-guide.md](agent-guide.md), and after every deploy that changes the catalogue, the transcription setting, the Compose file or the database schema. Record the date, who checked and the result; a failed line means the docs are corrected or the claim is marked not yet true before they are handed to an Organization.

Last run: 2026-11-27, against `main` at `bb94486` and the live endpoints.

| # | Check | How | Result |
|---|---|---|---|
| 1 | The chain table names every TEE and its region | Compare the table with the deployed Compose file (`PROXY_URL`, `PROXY_PINS_URL`), `packages/service/catalogue.json` and `TRANSCRIPTION_MODEL` (default in `packages/service/src/config.ts` unless the Compose file sets it) | Pass: RedPill for every model, Tinfoil second for `deepseek-v4-1-flash`, Whisper large v3 on RedPill, each region `null` with its source and date; Embed and wisp-proxy on Phala node `prod9`, location not published |
| 2 | No catalogue override in production | The measured Compose file sets no `MODEL_CATALOGUE_PATH` and its encrypted environment allows only `DATABASE_URL`, `OPERATOR_TOKEN`, the proxy credential and `SILENT_MODE` | Pass |
| 3 | wisp-proxy's provider verification still matches the guarantee | wisp-proxy's decision "the proxy verifies a transcription provider through ACI receipts and chat providers are not yet verified" | Pass: wisp-proxy's measured provider list on its `main` (`252fdc6`) has the Whisper transcriber with RedPill's accepted compose hashes; chat providers unverified, stated in the guarantee |
| 4 | The deployment record matches | `deploy/embed-app.json`, the live Embed pins (`https://pins.usewisp.io/embed/signed-pins.json`, signature checked with `wisp-embed-pins-1`) and the latest `compose-<hash>` release: same application ID and compose hash; the release's `app-compose.json` hashes to it | Pass: compose `12eb00a7…d003`, image `sha256:679d2c1f…b3cc` |
| 5 | Every allowed compose hash has a public release with source and build | `ComposeHashAdded` events on Base against the releases; the releases readable without a GitHub account | **Fail:** the repository is private; the release `compose-12eb00a7…` names the Deploy run's commit (`51ea69ac`) as its source, while the image was built from `31a557b6` |
| 6 | Member sign-in is the production Clerk instance | `MEMBER_JWT_ISSUER` in the Compose file | **Fail:** `artistic-lab-7416.clerk.accounts.dev` (development instance) |
| 7 | The service calls wisp-proxy with the Embed service credential | No `PROXY_REFRESH_TOKEN` or `OIDC_*` in the Compose file | **Fail:** pending ticket 29 (issue #7, PR #78) |
| 8 | Managed PostgreSQL in the service's region, backups kept 7 days | The database provider's settings | **Fail:** not set up (issue #44) |
| 9 | The stored-in-the-clear table matches the schema | Every column of `packages/service/migrations/*.sql` after the last migration, against the table in the guarantee | Pass through migration 015 |
| 10 | Retention claims match the code | Ticket 19 merged; `retentionMinutes` minimum 15, no zero; sweep interval; erasure routes | Pass |
| 11 | No content in logs | `packages/service/tests/integration/leaks.test.ts` passes on the release commit | Pass |
| 12 | The quick start's imports exist | `pnpm typecheck` covers `packages/server/examples` and `packages/react/examples` | Pass; the packages are on npm |
| 13 | Someone who did not write the quick start followed it end to end against the deployed service | Record who, when and every obstacle in issue #45 | **Not done** |
| 14 | Nothing depends on one customer's domain | A human read of every example | Pass; the examples are a generic project tracker |
| 15 | Deploy pause and pins margin still as described | The last Deploy run's trace (`deploy-trace` artifact) | **Fail:** no Deploy run has completed; the one run that reached the wait stopped about 3.1 minutes after the stop, plus Phala's restart |
| 16 | The agent guide matches the examples | The agent guide's two code blocks equal `packages/server/examples/quickStartBackend.ts` and `packages/react/examples/quickStartPanel.tsx` | Pass |
| 17 | The site builds, with `llms.txt`, `llms-full.txt` and a `.md` copy of every page | `pnpm --filter @wisp-embed/docs test` | Pass |
| 18 | The npm version has every command and import the docs name | Before the docs go live, publish a new version of protocol, sdk, react and server (a GitHub release from a `v*` tag); npm refuses a version again. Then `npm view @usewisp/embed-server@<version> bin exports` lists `embed-server`, `./onboarding`, `./keyApproval` and `./signedRequests`, and `npx @usewisp/embed-server@<version> --help` runs | **Not done:** 0.2.0 is not published |
