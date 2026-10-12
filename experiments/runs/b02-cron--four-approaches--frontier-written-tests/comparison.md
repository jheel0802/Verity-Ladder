# a cron schedule module: parse_cron(expr) validates a 5-field cron expression (minute hour day-of-month month day-of-week) supporting *, numbers, ranges a-b, lists a,b,c, steps */n and a-b/n, month names JAN-DEC and weekday names SUN-SAT (0 and 7 both mean Sunday), raising ValueError with a clear message for anything invalid; next_run(expr, after) takes a datetime and returns the first matching minute strictly after it (seconds dropped), using the standard rule that when both day-of-month and day-of-week are restricted a day matches if either one matches; it must find runs years ahead (for example Feb 29) without stepping minute by minute

File: backend/blog/triage_lab/feat_targets.py · 10/10/2026, 4:23:18 PM



**Comparison** (same hidden tests for all; paid output tokens in bold, since they cost the most)

| Approach | Result | Tests | Paid in / out | Free in / out | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- |
| Frontier direct | done at openai | 44/44 | 402 / **3523** | 0 / 0 | - | 41 s |
| Plan + tests + workers | done at free | 44/44 | 430 / **5521** | 2020 / 3915 | - | 70 s |
| Plan + workers | done at free | 21/44 | 340 / **922** | 1710 / 6088 | - | 87 s |
| Cheapest first | not done | - | 0 / **0** | 466 / 4636 | - | 12 s |

Writing the grading tests cost 430 in / 5521 out. That is counted only in "Plan + tests + workers", the one approach that uses them as instructions.

**Tokens by model** (failed attempts included)

| Approach | Role | Model | Calls | Tokens in | Tokens out | Paid |
| --- | --- | --- | --- | --- | --- | --- |
| Frontier direct | writer | openai: gpt-5.6-terra | 1 | 402 | 3523 | yes |
| Plan + tests + workers | planner | openai: gpt-5.6-terra | 1 | 430 | 5521 | yes |
| Plan + tests + workers | writer | free: openai/gpt-oss-120b | 1 | 2020 | 3915 | free |
| Plan + workers | planner | openai: gpt-5.6-terra | 1 | 340 | 922 | yes |
| Plan + workers | writer | free: openai/gpt-oss-120b | 2 | 1710 | 6088 | free |
| Cheapest first | writer | free: openai/gpt-oss-120b | 1 | 466 | 4636 | free |

Paid output tokens this run: 9966 (budget 10000).

All runs: **AI Triage: Show run report**.


## Files in this folder

- **Frontier direct**: 1-frontier-direct.py. Built "a cron schedule module: parse_cron(expr) valida..." in feat_targets.py (frontier direct): openai wrote it (+183 lines); graded by the hidden tests: 44/44 tests pass. Paid tokens 402 in / 3523 out. 41 s.
- **Plan + tests + workers**: 2-plan-tests-workers.py. Built "a cron schedule module: parse_cron(expr) valida..." in feat_targets.py (plan + tests + workers): openai wrote the plan and 14 tests, free implemented it (+228 lines), 44/44 tests pass. Paid tokens 430 in / 5521 out. 70 s.
- **Plan + workers**: 3-plan-workers.py. Built "a cron schedule module: parse_cron(expr) valida..." in feat_targets.py (plan + workers): openai wrote the plan, free implemented it (+258 lines); graded by the hidden tests: 21/44 tests pass. Paid tokens 340 in / 922 out. 87 s.
- **Cheapest first**: 4-cheapest-first.last-failed-try.py. Could not build "a cron schedule module: parse_cron(expr) valida..." in feat_targets.py (cheapest first): tried free. No paid tokens. 12 s.
- **tests.py**: the tests every approach was graded by
- **plan (with tests).md**: the plan written together with the tests
- **plan (plan only).md**: the short plan given to the plan + workers approach

Each code file is the whole file as that approach left it, so two of them can be diffed directly (in VS Code: select both in the Explorer, right-click, Compare Selected).
