# a cron schedule module: parse_cron(expr) validates a 5-field cron expression (minute hour day-of-month month day-of-week) supporting *, numbers, ranges a-b, lists a,b,c, steps */n and a-b/n, month names JAN-DEC and weekday names SUN-SAT (0 and 7 both mean Sunday), raising ValueError with a clear message for anything invalid; next_run(expr, after) takes a datetime and returns the first matching minute strictly after it (seconds dropped), using the standard rule that when both day-of-month and day-of-week are restricted a day matches if either one matches; it must find runs years ahead (for example Feb 29) without stepping minute by minute

File: backend/blog/triage_lab/feat_targets.py · 10/10/2026, 4:49:38 PM

**Tokens by model** (failed attempts included)

| Approach | Role | Model | Calls | Tokens in | Tokens out | Paid |
| --- | --- | --- | --- | --- | --- | --- |
| Plan + key tests + workers | planner | openai: gpt-5.6-terra | 1 | 467 | 2349 | yes |
| Plan + key tests + workers | writer | free: openai/gpt-oss-120b | 1 | 1264 | 3385 | free |


## Files in this folder

- **Plan + key tests + workers**: 3-plan-key-tests-workers.py. Built "a cron schedule module: parse_cron(expr) valida..." in feat_targets.py (plan + key tests + workers): openai wrote the plan and 6 key tests, free implemented it (+268 lines); graded by the hidden tests: 38/44 tests pass. Paid tokens 467 in / 2349 out. 64 s.
- **plan (key tests).md** and **key tests.py**: the plan and the few tests the key-tests approach worked against
- graded with tests saved in 2026-10-10_2019-a-cron-schedule-module-parse-cron-expr-v

Each code file is the whole file as that approach left it, so two of them can be diffed directly (in VS Code: select both in the Explorer, right-click, Compare Selected).
