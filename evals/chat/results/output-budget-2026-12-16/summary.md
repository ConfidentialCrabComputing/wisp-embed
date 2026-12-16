| Budget | Attempts | Answered | Length failures | Other failures | Median first text (ms) | Median answered (ms) | Output tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 8192 | 8 | 6 | 2 | 0 | 41405 | 37622 | 39397 |
| 16384 | 8 | 8 | 0 | 0 | 31541 | 49782 | 44967 |

| Kind | Rep | Budget | Outcome | First text (ms) | Answered (ms) | Duration (ms) | Calls | Input tokens | Output tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| longAnswer | 1 | 8192 | modelFailed/outputTokenLimit | 34049 | - | 96032 | 0 | 667 | 8192 |
| longAnswer | 1 | 16384 | completed | 24571 | 102011 | 102011 | 0 | 667 | 8969 |
| longAnswer | 2 | 8192 | modelFailed/outputTokenLimit | 35293 | - | 94693 | 0 | 667 | 8192 |
| longAnswer | 2 | 16384 | completed | 63161 | 142652 | 142652 | 0 | 667 | 13521 |
| manyCalls | 1 | 8192 | completed | 4927 | 14661 | 14661 | 24 | 738 | 1398 |
| manyCalls | 1 | 16384 | completed | 5011 | 14657 | 14657 | 24 | 738 | 1392 |
| manyCalls | 2 | 8192 | completed | - | 14648 | 14648 | 24 | 738 | 1378 |
| manyCalls | 2 | 16384 | completed | - | 14653 | 14653 | 24 | 738 | 1385 |
| reasoning | 1 | 8192 | completed | 41405 | 45223 | 45223 | 0 | 720 | 4030 |
| reasoning | 1 | 16384 | completed | 28594 | 32691 | 32691 | 0 | 720 | 2830 |
| reasoning | 2 | 8192 | completed | 25593 | 30021 | 30021 | 0 | 720 | 2654 |
| reasoning | 2 | 16384 | completed | 31541 | 35424 | 35424 | 0 | 720 | 3008 |
| longInput | 1 | 8192 | completed | 51048 | 56721 | 56721 | 0 | 8686 | 5980 |
| longInput | 1 | 16384 | completed | 58921 | 64143 | 64143 | 0 | 8686 | 6930 |
| longInput | 2 | 8192 | completed | 65064 | 70506 | 70506 | 0 | 8686 | 7573 |
| longInput | 2 | 16384 | completed | 58553 | 64140 | 64140 | 0 | 8686 | 6932 |
