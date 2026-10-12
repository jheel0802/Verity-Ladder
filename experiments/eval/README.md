# Evaluation tests for B-02 and B-03

Written from the feature descriptions only, before seeing which approach would win. No model wrote these.

## Files

| File | Who sees it | What it is |
| --- | --- | --- |
| `b02_known_test.py` | models (as the project's tests) | 11 tests: the main cron behaviour, the way a developer would test it |
| `b02_hidden_test.py` | only the grader | 35 tests: 32 exact edge cases, plus 3 logic checks over 300 generated expressions |
| `b03_known_test.py` | models (as the project's tests) | 8 tests: the main behaviour, and they fix the interface (`set_opt_out`, `set_quiet_hours`, `.outbox`, `.failures`) |
| `b03_hidden_test.py` | only the grader | 23 tests: 19 exact edge cases, plus 4 logic checks over generated templates, SMS lengths and repeat sequences |
| `quality.py` | grader | lint warnings, complexity, lines of code (no AI, no tests run) |
| `reference/` | nobody but us | implementations used to prove the tests can pass |

## Two kinds of hidden test

- **Exact checks:** one input, one known answer. Example: `0 0 * * 7` after Saturday 23:00 is Sunday 00:00.
- **Logic checks:** many generated inputs (fixed seed, so the same every run), each checked against a simple, obviously correct reference or a rule that must always hold. Example: every SMS part is at most 160 characters and the parts join back into the original text.

## How the tests were checked

- B-02: the generated cases were compared with croniter, a widely used cron library: 300 of 300 agree. croniter passes all 46 tests. (croniter has a bug with one-value weekday ranges like `6-6`, so the generator avoids them.)
- B-03: our reference package passes all 31 tests.
- Left out on purpose, because the descriptions don't decide them: listed at the top of each hidden test file.
- Run hidden tests with each test in its own process (`pytest --forked`), so one shared-state bug counts once instead of breaking every later test.

## Results on versions saved from earlier runs (built before these tests existed)

B-02, cron (known 11 / hidden 35):

| Version | Known | Hidden | Lint | Complexity avg / worst | Lines |
| --- | --- | --- | --- | --- | --- |
| Frontier direct | 11 | 35 | 0 | 9.3 / 21 | 152 |
| Plan + tests + workers | 11 | 35 | 4 | 10.2 / 26 | 168 |
| Self-tests (free) | 11 | 34 | 4 | 5.0 / 15 | 167 |
| Key tests | 10 | 29 | 2 | 7.9 / 26 | 209 |
| Cheapest first | 8 | 22 | 3 | 5.2 / 20 | 144 |
| Plan + workers | 6 | about 20 (hangs) | 3 | 9.1 / 28 | 199 |

B-03, notifications package (known 8 / hidden 23; method names mapped for grading since these were built before the known tests existed):

| Version | Known | Hidden | Lint | Complexity avg / worst | Lines |
| --- | --- | --- | --- | --- | --- |
| Frontier direct | 8 | 23 | 0 | 3.2 / 10 | 208 |
| Plan + tests + workers | 8 | 23 | 2 | 3.1 / 8 | 154 |
| Self-tests (free, last try) | 8 | 18 | 2 | 2.5 / 8 | 138 |
| Cheapest first | 6 | 17 | 0 | 3.0 / 11 | 154 |
