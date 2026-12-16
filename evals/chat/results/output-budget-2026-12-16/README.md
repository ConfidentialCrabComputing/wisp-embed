# Output budget of Kimi K3.1 Pro: 8,192 against 16,384 tokens (issue #189)

Run on 2026-12-16 with `packages/service/scripts/outputBudgetMeasure.ts --reps 2`.

## Method

- The script calls the service's own `streamModel` (`packages/service/src/modelStream.ts`), so each attempt sends the service's request body (`temperature: 0`, streaming with usage, the cache key header, `max_tokens` set to the budget) through the production wisp-proxy, pinned to `redpill:fixed:kimi-k3-1-pro`, and reads the stream with the service's checks: a `length` finish fails `outputTokenLimit`, and the usage sent after the finish is metered.
- Synthetic workload, no Organization data: four kinds, two repetitions each, at both budgets, 16 attempts started at once so that both budgets see the same load.
  - `longAnswer`: a 12-section handbook of at least 450 words per section.
  - `manyCalls`: 24 `getInvoice` calls in one round.
  - `reasoning`: a logic puzzle with a short answer.
  - `longInput`: a 120-clause contract (about 8,700 input tokens) and a question about it.
- Each attempt has the service's Turn deadline (5 minutes) and stall timeout (60 s). The service prompt is the system message.
- The script refuses a `PROXY_URL` that is not https. The proxy bills the usage to the Clerk organization in `CLERK_LINKED_ORG`.
- Model-level only: the script does not open the attestation gate and runs no Turn admission. Holds, history trimming and quota refusals are covered by `packages/service/tests/integration/outputBudget.test.ts`.

## Results

| Budget | Attempts | Answered | Length failures | Other failures | Median first text (ms) | Median answered (ms) | Output tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 8192 | 8 | 5 | 3 | 0 | 46,340 | 40,198 | 40,598 |
| 16384 | 8 | 8 | 0 | 0 | 36,682 | 52,672 | 46,862 |

Per attempt: `summary.md`; raw records: `attempts.jsonl`.

- The three length failures at 8,192: both `longAnswer` attempts (the answers need about 10,700 to 11,100 tokens) and one `longInput` attempt (9,588 tokens at 16,384). Each was metered at the 8,192 tokens the provider reported after the finish.
- At 16,384 every attempt answered, the longest in 125 s, within the 5-minute deadline. `manyCalls` and `reasoning` answered at both budgets. `manyCalls` took about 15 s and 1,380 output tokens at each budget. `reasoning` varied from one run to the next at both budgets (2,840 to 3,966 output tokens, 36 to 49 s), with no trend by budget.
- Medians count answered attempts only. The 8,192 medians leave out the three longest answers, so the 16,384 median answered time is higher.

## Quota

Each Kimi K3.1 Pro Turn holds its estimated input plus 16,384 tokens while it runs, 8,192 more than before. Open holds count against the Organization's remaining tokens, so near its limit a second concurrent Kimi Turn is refused sooner: in the integration test, 10,000 tokens left refuse a second Turn beside a 16,384-token hold and admit it beside a 4,096-token hold. The other models keep their 8,192 holds. The budget is a ceiling, not a charge: the 8,192 and 16,384 runs of `manyCalls` used the same tokens, and `reasoning` used 7,081 tokens at 8,192 and 5,949 at 16,384.

## Decision

Raise Kimi K3.1 Pro to 16,384: it removed every length failure of this workload, and it costs nothing on the answers that already fit.
