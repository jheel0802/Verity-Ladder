# a cron schedule module: parse_cron(expr) validates a 5-field cron expression (minute hour day-of-month month day-of-week) supporting *, numbers, ranges a-b, lists a,b,c, steps */n and a-b/n, month names JAN-DEC and weekday names SUN-SAT (0 and 7 both mean Sunday), raising ValueError with a clear message for anything invalid; next_run(expr, after) takes a datetime and returns the first matching minute strictly after it (seconds dropped), using the standard rule that when both day-of-month and day-of-week are restricted a day matches if either one matches; it must find runs years ahead (for example Feb 29) without stepping minute by minute

File: backend/blog/triage_lab/feat_targets.py · 10/10/2026, 6:56:57 PM



**Comparison** (same hidden tests for all; paid output tokens in bold, since they cost the most)

| Approach | Result | Project tests | Hidden tests | Paid in / out | Free in / out | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Frontier direct | done at openai | 11/11 | 35/35 | 895 / **3834** | 0 / 0 | - | 40 s |
| Free + project tests | done at free | 11/11 | 35/35 | 0 / **0** | 959 / 2574 | - | 8 s |
| Free + project tests + self-tests | done at free | 11/11 | 33/35 | 0 / **0** | 2478 / 7684 | - | 59 s |
| Plan + free + project tests | not done | 6/11 | 24/35 | 833 / **352** | 3085 / 8605 | - | 39 s |

Graded with b02_hidden_test.py, which no model saw.

**Tokens by model** (failed attempts included)

| Approach | Role | Model | Calls | Tokens in | Tokens out | Paid |
| --- | --- | --- | --- | --- | --- | --- |
| Frontier direct | writer | openai: gpt-5.6-terra | 1 | 895 | 3834 | yes |
| Free + project tests | writer | free: openai/gpt-oss-120b | 1 | 959 | 2574 | free |
| Free + project tests + self-tests | writer | free: openai/gpt-oss-120b | 2 | 2478 | 7684 | free |
| Plan + free + project tests | planner | openai: gpt-5.6-terra | 1 | 833 | 352 | yes |
| Plan + free + project tests | writer | free: openai/gpt-oss-120b | 2 | 3085 | 8605 | free |

Paid output tokens this run: 4186 (budget 15000).

All runs: **AI Triage: Show run report**.


## Files in this folder

- **Frontier direct**: 1-frontier-direct.py. Built "a cron schedule module: parse_cron(expr) valida..." in feat_targets.py (frontier direct): openai wrote it (+163 lines); graded by the hidden tests: 35/35 tests pass. Paid tokens 895 in / 3834 out. 40 s.
- **Free + project tests**: 2-free-project-tests.py. Built "a cron schedule module: parse_cron(expr) valida..." in feat_targets.py (free + project tests): free wrote it (+175 lines); graded by the hidden tests: 35/35 tests pass. No paid tokens. 8 s.
- **Free + project tests + self-tests**: 3-free-project-tests-self-tests.py. Built "a cron schedule module: parse_cron(expr) valida..." in feat_targets.py (free + project tests + self-tests): free wrote it (+176 lines); graded by the hidden tests: 33/35 tests pass. No paid tokens. 59 s.
- **Plan + free + project tests**: 4-plan-free-project-tests.last-failed-try.py. Could not build "a cron schedule module: parse_cron(expr) valida..." in feat_targets.py (plan + free + project tests): tried free. Paid tokens 833 in / 352 out. 39 s.
- graded with tests saved in b02_hidden_test.py

Each code file is the whole file as that approach left it, so two of them can be diffed directly (in VS Code: select both in the Explorer, right-click, Compare Selected).
