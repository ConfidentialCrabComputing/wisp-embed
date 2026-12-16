# release-token: realtime chunk size with the longest Session Token (#180, measure 8)

Verdict: **pass**. Chunk frames under the 65536-byte small-upload boundary (code: 65536): true. Computed sizes equal the SDK's sealed HTTP body: true. Chunks accepted by the local service: true.

Caps: Prompt Variables 8192 bytes of JSON, End User and usage group IDs 256 characters. One byte or character more answers {"promptVariables":400,"endUserID":400,"usageGroupID":400}.

| Token | Token bytes | End User ID JSON bytes | Usage group ID JSON bytes | Prompt Variables bytes | Inner request | Padded plaintext | Sealed frame | HTTP body | Outer / inner status |
|---|---|---|---|---|---|---|---|---|---|
| longest | 15338 | 1538 | 1538 | 8192 | 22042 | 32768 | 32788 | 32788 | 200 / 204 |
| short | 331 | 15 | 0 | 14 | 7035 | 8192 | 8212 | 8212 | 200 / 204 |

| Token | Chunks/s | Upload bytes/s | Upload | Audio bytes/s | Upload / audio | Catch-up in flight | Bytes in flight |
|---|---|---|---|---|---|---|---|
| longest | 5 | 163940 | 1311.5 kbit/s | 32000 | 5.12 | 16 | 524608 |
| short | 5 | 41060 | 328.5 kbit/s | 32000 | 1.28 | 16 | 131392 |
