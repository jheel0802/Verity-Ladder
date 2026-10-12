# B-02 (cron) re-scored on fair tests

The original 44 tests were written by OpenAI and include things the description never asked for (exact message words, time zones, None input, an error for impossible dates). Two more are disputed: a widely used library, croniter, disagrees with them (reversed range `5-1`, `*/1` in a day field). croniter itself scored only 31/44 on the original tests.

`b02-fair-tests.py` keeps the 37 tests that check only what the description asked for. croniter passes all 37.

| Approach | Fair (37) | Original (44) | Paid output tokens |
| --- | --- | --- | --- |
| Frontier direct | 37 | 44 | 3,523 |
| Plan + tests + workers | 37 | 44 | 5,521 |
| Cheapest first + self-tests (gpt-oss) | 36 | 40 | 0 |
| Plan + key tests + workers | 32 | 38 | 2,349 |
| Plan + workers | 29 | 21 | 922 |
| Cheapest first, no tests (last try) | 26 | 25 | 0 |

Self-tests' one real miss: weekday 7 is rejected instead of meaning Sunday.
