# an LRUCache class: LRUCache(capacity) with get(key, default=None) and put(key, value); evicts the least recently used key when full; get counts as a use; capacity must be a positive int or raise ValueError

File: backend/blog/triage_lab/feat_targets.py · 10/10/2026, 3:09:02 PM



**Comparison** (same hidden tests for all; paid output tokens in bold, since they cost the most)

| Approach | Result | Tests | Paid in / out | Free in / out | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- |
| Frontier direct | done at openai | 18/18 | 303 / **169** | 0 / 0 | - | 5 s |
| Plan + tests + workers | done at free | 18/18 | 331 / **942** | 1318 / 407 | - | 13 s |
| Plan + workers | done at free | 18/18 | 241 / **171** | 535 / 451 | - | 10 s |
| Cheapest first | done at free | 17/18 | 0 / **0** | 367 / 447 | - | 2 s |

Writing the grading tests cost 331 in / 942 out. That is counted only in "Plan + tests + workers", the one approach that uses them as instructions.

**Tokens by model** (failed attempts included)

| Approach | Role | Model | Calls | Tokens in | Tokens out | Paid |
| --- | --- | --- | --- | --- | --- | --- |
| Frontier direct | writer | openai: gpt-5.6-terra | 1 | 303 | 169 | yes |
| Plan + tests + workers | planner | openai: gpt-5.6-terra | 1 | 331 | 942 | yes |
| Plan + tests + workers | writer | free: openai/gpt-oss-120b | 1 | 1318 | 407 | free |
| Plan + workers | planner | openai: gpt-5.6-terra | 1 | 241 | 171 | yes |
| Plan + workers | writer | free: openai/gpt-oss-120b | 1 | 535 | 451 | free |
| Cheapest first | writer | free: openai/gpt-oss-120b | 1 | 367 | 447 | free |

All runs: **AI Triage: Show run report**.


## Files in this folder

- **Frontier direct**: 1-frontier-direct.py. Built "an LRUCache class: LRUCache(capacity) with get(..." in feat_targets.py (frontier direct): openai wrote it (+22 lines); graded by the hidden tests: (see table) tests pass. Paid tokens 303 in / 169 out. 5 s.
- **Plan + tests + workers**: 2-plan-tests-workers.py. Built "an LRUCache class: LRUCache(capacity) with get(..." in feat_targets.py (plan + tests + workers): openai wrote the plan and 11 tests, free implemented it (+24 lines), 18/18 tests pass. Paid tokens 331 in / 942 out. 13 s.
- **Plan + workers**: 3-plan-workers.py. Built "an LRUCache class: LRUCache(capacity) with get(..." in feat_targets.py (plan + workers): openai wrote the plan, free implemented it (+23 lines); graded by the hidden tests: (see table) tests pass. Paid tokens 241 in / 171 out. 10 s.
- **Cheapest first**: 4-cheapest-first.py. Built "an LRUCache class: LRUCache(capacity) with get(..." in feat_targets.py (cheapest first): free wrote it (+37 lines); graded by the hidden tests: (see table) tests pass. No paid tokens. 2 s.
- **tests.py**: the tests every approach was graded by
- **plan (with tests).md**: the plan written together with the tests
- **plan (plan only).md**: the short plan given to the plan + workers approach

Each code file is the whole file as that approach left it, so two of them can be diffed directly (in VS Code: select both in the Explorer, right-click, Compare Selected).

_Test counts corrected afterwards: version 0.3.3 misread pytest output. Real results: 18/18, 18/18, 18/18, 17/18 (cheapest first failed the bool-capacity test)._
