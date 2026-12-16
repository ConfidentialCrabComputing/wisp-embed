| Budget | Attempts | Answered | Length failures | Other failures | Median first text (ms) | Median answered (ms) | Output tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 8192 | 8 | 5 | 3 | 0 | 46340 | 40198 | 40598 |
| 16384 | 8 | 8 | 0 | 0 | 36682 | 52672 | 46862 |

| Kind | Rep | Budget | Outcome | First text (ms) | Answered (ms) | Duration (ms) | Calls | Input tokens | Output tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| longAnswer | 1 | 8192 | modelFailed/outputTokenLimit | 38495 | - | 95426 | 0 | 667 | 8192 |
| longAnswer | 1 | 16384 | completed | 36685 | 119171 | 119171 | 0 | 667 | 10742 |
| longAnswer | 2 | 8192 | modelFailed/outputTokenLimit | 31275 | - | 97633 | 0 | 667 | 8192 |
| longAnswer | 2 | 16384 | completed | 38990 | 124777 | 124777 | 0 | 667 | 11139 |
| manyCalls | 1 | 8192 | completed | - | 14879 | 14879 | 24 | 738 | 1379 |
| manyCalls | 1 | 16384 | completed | 5133 | 15136 | 15136 | 24 | 738 | 1388 |
| manyCalls | 2 | 8192 | completed | - | 14985 | 14985 | 24 | 738 | 1386 |
| manyCalls | 2 | 16384 | completed | 4917 | 14854 | 14854 | 24 | 738 | 1381 |
| reasoning | 1 | 8192 | completed | 46340 | 48713 | 48713 | 0 | 719 | 3966 |
| reasoning | 1 | 16384 | completed | 33048 | 36216 | 36216 | 0 | 719 | 2840 |
| reasoning | 2 | 8192 | completed | 37751 | 40198 | 40198 | 0 | 719 | 3115 |
| reasoning | 2 | 16384 | completed | 36679 | 39080 | 39080 | 0 | 719 | 3109 |
| longInput | 1 | 8192 | modelFailed/outputTokenLimit | 75840 | - | 81042 | 0 | 8686 | 8192 |
| longInput | 1 | 16384 | completed | 87348 | 92342 | 92342 | 0 | 8686 | 9588 |
| longInput | 2 | 8192 | completed | 56941 | 62341 | 62341 | 0 | 8686 | 6176 |
| longInput | 2 | 16384 | completed | 60515 | 66264 | 66264 | 0 | 8686 | 6675 |
