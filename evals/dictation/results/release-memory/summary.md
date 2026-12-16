# release-memory: realtime dictation memory (#180, measure 7)

Verdict: **incomplete**. Each unit is one End User with one worst-case live dictation and one kept final result. The fit counts the live dictations still holding their audio at the measure; a ramp that lost more than 5% of them before the measure makes the run incomplete.

- Live dictation: room 16384 bytes, language ru, text of 15104 UTF-16 code units held as a two-byte string (30208 bytes), 110 chunks held in the service (704000 bytes) after the chunks the sockets absorb (135, 135, 135 per repeat), one open event stream.
- Kept final result: the same text, charged 30208 bytes.
- Charged per live dictation: 992768 bytes (code: 992768); per unit: 1022976 bytes.

| Measure | Slope (bytes per unit) | Per repeat | Intercept | Slope at the held-audio cap | At cap / charge per unit |
|---|---|---|---|---|---|
| rss | 1,607,676 | 1,874,761, 1,633,288, 1,605,819 | 202.8 MiB | 1,863,676 | 1.822 |
| heapUsed + external | 980,468 | 1,044,432, 982,794, 969,240 | 37.3 MiB | 1,236,468 | 1.209 |
| heapUsed + external + arrayBuffers | 1,767,424 | 1,842,487, 1,774,645, 1,747,891 | 37.7 MiB | 2,023,424 | 1.978 |
| open files | 2.98 per unit | 3.47, 2.94, 2.99 | 37 | | |

The slope at the held-audio cap adds the 256000 bytes that each live dictation holds below the 960 KB cap, a margin so that one chunk too many never ends it. The verdict passes when rss and heapUsed + external at the cap are both at or below the charge per unit.

arrayBuffers is part of external in Node, so heapUsed + external + arrayBuffers counts array buffers twice; it is shown because #180 asks for it, not used for the verdict.

Open files count every socket of the child, including the harness's keep-alive connections, whose number follows the harness's concurrency rather than the number of dictations.

| Repeat | Ramp | Organizations | Live | Holding | Kept | rss | heapUsed | external | arrayBuffers | Open files | Hold phase | Complete |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 0 | 0 | 0 | 0 | 0 | 207.4 MiB | 32.2 MiB | 4.4 MiB | 0.1 MiB | 33 | 0.0 s | true |
| 1 | 25 | 1 | 25 | 25 | 25 | 237.0 MiB | 36.7 MiB | 23.3 MiB | 19.1 MiB | 108 | 1.3 s | true |
| 1 | 50 | 1 | 50 | 50 | 50 | 283.2 MiB | 41.7 MiB | 43.0 MiB | 38.7 MiB | 183 | 2.6 s | true |
| 1 | 100 | 2 | 100 | 43 | 100 | 299.9 MiB | 45.2 MiB | 36.2 MiB | 32.0 MiB | 214 | 6.3 s | false |
| 2 | 0 | 0 | 0 | 0 | 0 | 199.2 MiB | 32.1 MiB | 4.4 MiB | 0.1 MiB | 31 | 0.0 s | true |
| 2 | 25 | 1 | 25 | 25 | 25 | 236.5 MiB | 36.8 MiB | 23.3 MiB | 19.1 MiB | 108 | 1.3 s | true |
| 2 | 50 | 1 | 50 | 50 | 50 | 274.9 MiB | 41.6 MiB | 42.8 MiB | 38.5 MiB | 181 | 2.4 s | true |
| 2 | 100 | 2 | 100 | 100 | 100 | 354.7 MiB | 50.3 MiB | 79.8 MiB | 75.6 MiB | 326 | 4.2 s | true |
| 3 | 0 | 0 | 0 | 0 | 0 | 200.5 MiB | 32.2 MiB | 4.4 MiB | 0.1 MiB | 31 | 0.0 s | true |
| 3 | 25 | 1 | 25 | 25 | 25 | 227.2 MiB | 37.0 MiB | 23.3 MiB | 19.1 MiB | 108 | 1.2 s | true |
| 3 | 50 | 1 | 50 | 50 | 50 | 281.4 MiB | 42.6 MiB | 43.1 MiB | 38.9 MiB | 181 | 2.1 s | true |
| 3 | 100 | 2 | 100 | 100 | 100 | 349.3 MiB | 50.3 MiB | 78.6 MiB | 74.3 MiB | 331 | 3.7 s | true |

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
