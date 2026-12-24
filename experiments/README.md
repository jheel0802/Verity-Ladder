# Experiments

The question behind Verity Ladder (called AI Triage when these ran, so the raw logs use that name): **can free models do most coding work if every answer is checked, and where does
a paid frontier model actually earn its cost?** A popular answer is "manager and workers": the frontier model plans
and free models implement. These experiments tested that against simpler options, and the results changed the
extension's design.

Everything here is raw data: every generated version of every feature, the comparisons the extension wrote,
the tests, and the run logs.

## Setup

**Models.** Free: `openai/gpt-oss-120b` on Groq's free tier. Paid: OpenAI, auto-picked to `gpt-5.6-terra`.
Also tried: `qwen/qwen3.8-27b` on Groq (unusable for features: its free tier allows 1,000 output tokens a minute)
and `qwen2.5-coder:3b` on Ollama on an 8 GB laptop (too slow and too weak for anything past small fixes).

**Tasks** ([tasks.md](tasks.md)), built into small Django and React practice apps:

| Task | What | Size |
| --- | --- | --- |
| B-01 | LRU cache class | easy, one file |
| B-02 | cron expression parser and `next_run` | hard, one file, about 150 lines |
| B-03 | notifications package: templates, channels, preferences, dispatcher | hard, 5 files, about 250 lines |

**Approaches.** Each started from the same empty target with the same description.

| Approach | Who plans | Who writes the code | What it is checked against while working |
| --- | --- | --- | --- |
| Frontier direct | nobody | paid model | compiles |
| Plan + tests + workers | paid model writes a plan and tests | free model | the paid model's tests |
| Plan + key tests + workers | paid model writes a plan and at most 6 tests | free model | those tests |
| Plan + workers | paid model writes a plan | free model | compiles |
| Free + self-tests | nobody | free model, plus its own tests | its own tests |
| Free + project tests | nobody | free model | the project's tests |
| Free + project tests + self-tests | nobody | free model, plus its own tests | the project's tests and its own |
| Plan + free + project tests | paid model writes a plan | free model | the project's tests |
| Free, no tests | nobody | free model | compiles |

Free models get one retry on the same model with the exact failure; paid models never retry.

## How grading changed (and why it matters)

The grading had to be fixed twice. Both fixes changed the results.

1. **Frontier-written grading tests (first runs).** The paid model wrote the tests that graded everyone. On B-03 its
   tests used method names it had invented in its own plan, so frontier direct, which never saw that plan, scored 2/12
   on code that was actually correct. Plan + tests + workers scored 12/12 partly because it had seen the names.
2. **Neutral re-scoring.** The saved versions were re-graded with tests that use only what the description says
   (37 for B-02, 16 for B-03). For B-02, those tests were checked against croniter, a widely used cron library.
3. **Project tests and hidden tests (final runs).** Tests were written before the runs from the descriptions alone,
   in two sets ([eval/](eval/README.md)):
   - *Known* tests, like a project's own suite. Every approach can see them.
   - *Hidden* tests, never shown to a model: exact edge cases plus logic checks over hundreds of generated inputs
     with a fixed seed. Graded with each test in its own process, so one shared-state bug counts once.

The known and hidden tests were written by the author with an AI assistant (Claude), not by any model being compared.

## Results

### B-01, LRU cache (frontier-written tests, 18)

| Approach | Tests | Paid output tokens | Time |
| --- | --- | --- | --- |
| Frontier direct | 18/18 | 169 | 5 s |
| Plan + workers | 18/18 | 171 | 10 s |
| Plan + tests + workers | 18/18 | 942 | 13 s |
| Free, no tests | 17/18 | 0 | 2 s |

On an easy task, a plan costs as much as just writing the code, and the tests cost five times more.

### B-02, cron, first runs (frontier-written tests 44, neutral tests 37)

| Approach | Neutral (37) | Frontier-written (44) | Paid output tokens |
| --- | --- | --- | --- |
| Frontier direct | 37 | 44 | 3,523 |
| Plan + tests + workers | 37 | 44 | 5,521 |
| Free + self-tests | 36 | 40 | 0 |
| Plan + key tests + workers | 32 | 38 | 2,349 |
| Plan + workers | 29 | 21 | 922 |
| Free, no tests | 26 | 25 | 0 |

### B-03, notifications, first runs (frontier-written tests 12, neutral tests 16)

| Approach | Neutral (16) | Frontier-written (12) | Paid output tokens |
| --- | --- | --- | --- |
| Frontier direct | 16 | 2 | 4,184 |
| Plan + tests + workers | 16 | 12 | 6,060 |
| Free + self-tests | 15 | 2 | 0 |
| Free, no tests | 13 | 1 | 0 |

### Final runs: project tests visible, hidden tests grade

B-02, cron (11 project tests, 35 hidden):

| Approach | Project tests | Hidden tests | Paid output tokens | Time |
| --- | --- | --- | --- | --- |
| Frontier direct | 11/11 | **35/35** | 3,834 | 40 s |
| **Free + project tests** | 11/11 | **35/35** | **0** | **8 s** |
| Free + project tests + self-tests | 11/11 | 33/35 | 0 | 59 s |
| Plan + free + project tests | 6/11 | 24/35 | 352 | 39 s, not done |

B-03, notifications package (8 project tests, 23 hidden):

| Approach | Project tests | Hidden tests | Paid output tokens | Time |
| --- | --- | --- | --- | --- |
| Frontier direct | 8/8 | 21/23 | 3,056 | 33 s |
| **Free + project tests** | 8/8 | **22/23** | **0** | 33 s |
| Free + project tests + self-tests | 8/8 | 22/23 | 0 | 17 s |
| Plan + free + project tests | 8/8 | 21/23 | 3,157 | 93 s |

### Code quality

Lint warnings (ruff), cyclomatic complexity (radon) and lines, on the versions saved from the first runs
([eval/quality.py](eval/quality.py)):

| B-02 version | Hidden tests | Lint | Complexity avg / worst | Lines |
| --- | --- | --- | --- | --- |
| Frontier direct | 35 | 0 | 9.3 / 21 | 152 |
| Plan + tests + workers | 35 | 4 | 10.2 / 26 | 168 |
| Free + self-tests | 34 | 4 | 5.0 / 15 | 167 |
| Plan + key tests + workers | 29 | 2 | 7.9 / 26 | 209 |
| Free, no tests | 22 | 3 | 5.2 / 20 | 144 |
| Plan + workers | about 20 (hangs) | 3 | 9.1 / 28 | 199 |

Reading the code side by side: the frontier versions add good practice nobody asked for (input validation, full
failure records, failing loudly). The free versions write to the tests: thinner error handling and some unused
imports, but the free cron finds the next run by skipping whole months, which was 10 to 25 times faster in a quick
benchmark than the frontier version, which walks day by day.

### Test strength

Which tests catch bugs best? Each saved test set was run against frontier cron code with 40 deliberate bugs
(`<` to `<=`, `and` to `or`, `0` to `1`, ...), using the extension's own mutation engine ([test-strength/](test-strength/)).
Two frontier versions were used, from the first runs and the final runs; a test set that imports names a version
doesn't have could not run against it (shown as -).

| Tests | Written by | First-run code | Final-run code |
| --- | --- | --- | --- |
| Hidden tests: exact checks plus generated inputs (35) | author with Claude | **78%** | **88%** |
| Grading tests (44) | frontier model | 68% | - |
| Its own tests (8, first run) | free model | 68% | - |
| Its own tests (12, final run) | free model | 65% | 63% |
| Known project tests (11) | author with Claude | 60% | 68% |
| Key tests (6) | frontier model | 58% | 60% |

The free model's 8 tests caught as many bugs as the frontier model's 44, and the tests with generated inputs caught
the most on both versions. On the final-run code, no test set noticed a range like `9-17` silently dropping 17.

## Findings

1. **Plans did not improve correctness.** Plan + workers scored lowest or near lowest on every hard task, and a plan
   once specified a wrong interface (`parse_cron` returning a tuple) that the worker then faithfully built.
   Plans also cost paid tokens: on B-03 the plan alone (3,157 output tokens) cost more than frontier writing
   the whole package (3,056).
2. **With the project's own tests, the free model matched the frontier model:** 35/35 vs 35/35 on cron, at no cost
   and in 8 seconds instead of 40, and 22/23 vs 21/23 on the package.
3. **Who writes the grading tests decides the winner.** Frontier-written tests encoded the frontier model's own
   guesses (invented method names), so a comparison graded by them is not fair.
4. **Without project tests, self-tests are a reasonable fallback** (33/35 and 22/23), but slower.
5. **Neither model is safe beyond what is tested.** Frontier code is more defensive; free code is shaped by the tests.
6. **Tests that check many generated inputs caught more bugs than any writer's hand-picked examples.**
7. **Rate limits matter as much as quality.** A capable free model with a tight per-minute limit is useless for features.

## What changed in the extension

- **Build feature's default:** a free model works against your tests, and you're asked before a paid model is tried.
  The manager and plan approaches became a hidden experiment command.
- **Make test cases** checks new tests by putting deliberate bugs into the code, and sends weak tests back.
- **Setup rates each free model** on three small tasks, so a model that can't build features is never asked to.
- **Type-checker findings no longer fail an answer.** A type-only finding (Pylance on `-> (int, int)`) had failed valid
  code. Only problems that stop the code running count.
- **Spending guardrails:** a paid budget per run, no paid retries, and a question before any paid call. These came
  after a run that spent more than it should have because of extension bugs.

## Limits of this evidence

- One run per approach per task. Models are not deterministic, so small differences (22 vs 21) are not meaningful.
- Two model families, three tasks, all Python.
- The tasks, project tests and hidden tests were written by the same person (with the same AI assistant) who built
  the extension, so they may suit its design. A third party's real project would be a fairer test.
- Cost is measured in tokens. Prices change, so dollar amounts were left out.

## Files

| Path | What |
| --- | --- |
| [tasks.md](tasks.md) | the three feature descriptions, exactly as given |
| [runs/](runs/) | one folder per Build feature run: `comparison.md`, every approach's code, plans, and the tests involved |
| [eval/](eval/) | project and hidden tests, reference solutions, `quality.py` |
| [test-strength/](test-strength/) | the mutation script and its output |
| [logs/](logs/) | raw run logs (`runs.jsonl`), the history file, and the config used, from the last two practice rounds |

The first B-02 run is left out: extension bugs at the time (a 3,072 output-token cap on Groq, no paid budget)
made it invalid.

### Re-running the test-strength check

```bash
npm install && npm run compile          # builds the mutation engine into out/
pip install pytest
node experiments/test-strength/score_tests.js python3 blog.triage_lab.feat_targets \
  "experiments/runs/b02-cron--project-tests/1-frontier-direct.py" 40 \
  "known=experiments/eval/b02_known_test.py" "hidden=experiments/eval/b02_hidden_test.py"
```

The tests import `blog.triage_lab.feat_targets`, the module path in the practice app; the script rewrites that
import to point at the code under test.
