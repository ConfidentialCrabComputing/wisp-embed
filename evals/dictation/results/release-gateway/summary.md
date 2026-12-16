# Phala gateway and wisp-proxy deadlines

| Case | Outcome | Headers before request end | First delta before request end | Final after end | Drains | Max write wait |
|---|---|---|---|---|---|---|
| paced 30 s, 25 s pause in the middle | done | true | true | 632 ms | 0 | 0 ms |
| paced 30 s, 32 s pause in the middle | error timeout | false | false | null ms | 0 | 0 ms |
| 60 s sent at once | done | true | false | 19116 ms | 27 | 303 ms |
