# release-memory-2026-12-15b: realtime dictation memory (#180, measure 7)

Verdict: **fail**. Each unit is one End User with one worst-case live dictation and one kept final result. The fit counts the live dictations still holding their audio at the measure; a ramp that lost more than 5% of them before the measure makes the run incomplete.

- Live dictation: room 16384 bytes, language ru, text of 15104 UTF-16 code units held as a two-byte string (30208 bytes), 110 chunks held in the service (704000 bytes) after the chunks the sockets absorb (135, 135, 135 per repeat), one open event stream.
- Kept final result: the same text, charged 30208 bytes.
- Charged per live dictation: 992768 bytes (code: 992768); per unit: 1022976 bytes.

| Measure | Slope (bytes per unit) | Per repeat | Intercept | Slope at the held-audio cap | At cap / charge per unit |
|---|---|---|---|---|---|
| rss | 1,409,523 | 1,392,921, 1,383,540, 1,452,109 | 207.6 MiB | 1,665,523 | 1.628 |
| heapUsed + external | 980,492 | 994,615, 974,628, 972,233 | 36.9 MiB | 1,236,492 | 1.209 |
| heapUsed + external + arrayBuffers | 1,769,230 | 1,793,481, 1,761,824, 1,752,385 | 37.3 MiB | 2,025,230 | 1.980 |
| open files | 2.99 per unit | 2.99, 2.99, 2.99 | 32 | | |

The slope at the held-audio cap adds the 256000 bytes that each live dictation holds below the 960 KB cap, a margin so that one chunk too many never ends it. The verdict passes when rss and heapUsed + external at the cap are both at or below the charge per unit.

arrayBuffers is part of external in Node, so heapUsed + external + arrayBuffers counts array buffers twice; it is shown because #180 asks for it, not used for the verdict.

Open files count every socket of the child, including the harness's keep-alive connections, whose number follows the harness's concurrency rather than the number of dictations.

| Repeat | Ramp | Organizations | Live | Holding | Kept | rss | heapUsed | external | arrayBuffers | Open files | Hold phase | Complete |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 0 | 0 | 0 | 0 | 0 | 207.1 MiB | 32.1 MiB | 4.4 MiB | 0.1 MiB | 31 | 0.0 s | true |
| 1 | 25 | 1 | 25 | 25 | 25 | 251.2 MiB | 36.9 MiB | 23.4 MiB | 19.2 MiB | 108 | 1.2 s | true |
| 1 | 50 | 1 | 50 | 50 | 50 | 277.8 MiB | 41.5 MiB | 42.5 MiB | 38.3 MiB | 181 | 2.1 s | true |
| 1 | 100 | 2 | 100 | 100 | 100 | 343.1 MiB | 50.8 MiB | 80.5 MiB | 76.3 MiB | 331 | 3.9 s | true |
| 2 | 0 | 0 | 0 | 0 | 0 | 201.3 MiB | 32.1 MiB | 4.4 MiB | 0.1 MiB | 31 | 0.0 s | true |
| 2 | 25 | 1 | 25 | 25 | 25 | 235.8 MiB | 37.6 MiB | 23.3 MiB | 19.1 MiB | 108 | 1.2 s | true |
| 2 | 50 | 1 | 50 | 50 | 50 | 270.3 MiB | 41.4 MiB | 43.0 MiB | 38.7 MiB | 181 | 2.1 s | true |
| 2 | 100 | 2 | 100 | 100 | 100 | 333.4 MiB | 50.3 MiB | 79.4 MiB | 75.1 MiB | 331 | 4.0 s | true |
| 3 | 0 | 0 | 0 | 0 | 0 | 196.5 MiB | 32.1 MiB | 4.4 MiB | 0.1 MiB | 31 | 0.0 s | true |
| 3 | 25 | 1 | 25 | 25 | 25 | 255.0 MiB | 36.6 MiB | 23.3 MiB | 19.1 MiB | 108 | 1.4 s | true |
| 3 | 50 | 1 | 50 | 50 | 50 | 284.1 MiB | 42.6 MiB | 42.7 MiB | 38.4 MiB | 181 | 2.0 s | true |
| 3 | 100 | 2 | 100 | 100 | 100 | 340.9 MiB | 50.2 MiB | 78.7 MiB | 74.5 MiB | 331 | 3.0 s | true |

## Published capacity at 992768 bytes per live dictation

| Machine | Share (a quarter) | Per service | Part (an eighth of the share) | Per Organization |
|---|---|---|---|---|
| 4 GiB | 1024.0 MiB | 1081 | 128.0 MiB | 135 |
| 8 GiB | 2048.0 MiB | 2163 | 256.0 MiB | 270 |
| 16 GiB | 4096.0 MiB | 4326 | 512.0 MiB | 540 |

## Other limits that can bind first

| Limit | Value | Dictations | Note |
|---|---|---|---|
| MAX_OPEN_RESPONSES, steady | 4000 | 4000 | each live dictation keeps its event stream open, one open response |
| MAX_OPEN_RESPONSES, all in catch-up | 4000 | 235 | event stream plus 16 chunk requests in flight; past it the tunnel answers busy |
| MAX_SMALL_PENDING_UPLOADS, all in catch-up | 512 bodies of at most 65536 bytes | 32 | 16 chunk bodies read at once per dictation in catch-up; a chunk frame over 65536 bytes would queue with the 64 large uploads instead |
| ledger pool | 4 connections | n/a | one ledger write a second per live dictation: at most 4 x 1000 / (write ms) dictations |
| starts per End User | burst 6, 0.1/s | n/a | one live dictation per End User in any case |
| starts per Organization | burst 120, 2/s | 120 | starts past the burst come at the sustained rate |
| starts per service (provider) | burst 600, 10/s | 600 | starts past the burst come at the sustained rate |
