# B-03 (notifications package) re-scored on fair tests

The original 12 tests used method names and constructor arguments that OpenAI invented in its plan, so any approach that never saw the plan failed on names, not behaviour.

`b03-fair-tests.py` has 16 tests that use only names from the description. How to opt a user out or set quiet hours was not specified, so a small adapter finds each version's own method. Ambiguous points accept both readings ("retries up to 3 times" = 3 or 4 attempts; no test sits exactly on a time boundary).

| Approach | Fair (16) | Original (12) | Paid output tokens |
| --- | --- | --- | --- |
| Frontier direct | 16 | 2 | 4,184 |
| Plan + tests + workers | 16 | 12 | 6,060 |
| Cheapest first + self-tests (last try) | 15 | 2 | 0 |
| Cheapest first, no tests | 13 | 1 | 0 |

Real bugs found:
- Self-tests: both channels of a type share one outbox (a class-level list). Its own tests caught this, but it ran out of tries.
- Cheapest first: short SMS gets a "(1/1) " prefix; shared outbox; the repeat check runs per channel, so the second channel is wrongly dropped.
