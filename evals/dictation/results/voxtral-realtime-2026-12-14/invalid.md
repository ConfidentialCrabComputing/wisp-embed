# Invalid run

This run does not count. After 430 sessions, the name `router-0.tinfoil.sh` stopped resolving (ENOTFOUND) on the machine that ran it. The next 140 sessions failed with `network` before any socket opened, and one session timed out at the same time. It was made at commit `85f2465`, before the fourth review, so its samples and errors have no UTC windows and its errors have no session IDs.

The run that counts is `voxtral-realtime-2026-12-14c`, with its verdict in `verdict-2026-12-14c`. This folder stays as evidence of the failure.
