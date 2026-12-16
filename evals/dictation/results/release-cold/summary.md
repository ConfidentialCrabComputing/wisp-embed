# Cold starts through the full stack

Opportunistic: wisp-proxy's router cache and attestation are not reset between starts.

- Starts: 60 of 60, fallbacks to clip: 0 (0.0%), limit 10%: passes
- Capture to acceptance: p50 839 ms, p95 984 ms, max 1863 ms (budget 5000 ms)
- Start PUT to acceptance: p50 839 ms, p95 984 ms, max 1863 ms (budget 3000 ms)
- Accepted but over a budget: 0; results not confirmed: 0
