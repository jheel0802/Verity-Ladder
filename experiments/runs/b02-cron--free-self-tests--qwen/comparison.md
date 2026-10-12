# a cron schedule module: parse_cron(expr) validates a 5-field cron expression (minute hour day-of-month month day-of-week) supporting *, numbers, ranges a-b, lists a,b,c, steps */n and a-b/n, month names JAN-DEC and weekday names SUN-SAT (0 and 7 both mean Sunday), raising ValueError with a clear message for anything invalid; next_run(expr, after) takes a datetime and returns the first matching minute strictly after it (seconds dropped), using the standard rule that when both day-of-month and day-of-week are restricted a day matches if either one matches; it must find runs years ahead (for example Feb 29) without stepping minute by minute

File: backend/blog/triage_lab/feat_targets.py · 10/10/2026, 4:47:52 PM

**Tokens by model** (failed attempts included)

| Approach | Role | Model | Calls | Tokens in | Tokens out | Paid |
| --- | --- | --- | --- | --- | --- | --- |
| Cheapest first + self-tests | writer | qwen: qwen/qwen3.8-27b | 1 | 433 | 3228 | free |


## Files in this folder

- **Cheapest first + self-tests**: 5-cheapest-first-self-tests.last-failed-try.py. Could not build "a cron schedule module: parse_cron(expr) valida..." in feat_targets.py (cheapest first + self-tests): tried qwen. No paid tokens. 18 s.
- graded with tests saved in 2026-10-10_2044-a-cron-schedule-module-parse-cron-expr-v

Each code file is the whole file as that approach left it, so two of them can be diffed directly (in VS Code: select both in the Explorer, right-click, Compare Selected).
