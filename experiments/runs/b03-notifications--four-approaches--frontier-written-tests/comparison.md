# a notifications package: templates.py with render(template, context) that fills {name} placeholders, raises MissingField for unknown names, and supports {{ and }} as literal braces; channels.py with an abstract Channel (send(recipient, text)) and EmailChannel and SmsChannel that append to an in-memory outbox list; SMS splits text longer than 160 characters into parts prefixed "(1/3) ", counting the prefix in the 160; preferences.py with PreferenceStore for per-user opt-out by channel name and quiet hours given as start and end hours that may wrap past midnight; dispatcher.py with Dispatcher(channels, preferences, clock) where clock() returns the current datetime, and dispatch(user, template, context, channels=None) renders once, skips opted-out channels, holds messages during the user's quiet hours in a pending queue that flush_pending() sends once quiet hours end, retries a channel that raises up to 3 times and then records it in a failures list, and drops a repeat of the same user and text within 10 minutes; __init__.py exports the public names

Package: backend/blog/triage_lab/notify · 10/10/2026, 5:04:18 PM



**Comparison** (same hidden tests for all; paid output tokens in bold, since they cost the most)

| Approach | Result | Tests | Paid in / out | Free in / out | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- |
| Frontier direct | done at openai | 2/12 | 457 / **4184** | 0 / 0 | - | 40 s |
| Plan + tests + workers | done at free | 12/12 | 527 / **6060** | 7095 / 9048 | - | 100 s |
| Plan + key tests + workers | not done | - | 0 / **0** | 0 / 0 | - | 0 s |
| Plan + workers | not done | - | 0 / **0** | 0 / 0 | - | 0 s |
| Cheapest first + self-tests | not done | - | 0 / **0** | 1818 / 7208 | - | 38 s |
| Cheapest first | done at free | 1/13 | 0 / **0** | 521 / 3443 | - | 16 s |

Writing the grading tests cost 527 in / 6060 out. That is counted only in "Plan + tests + workers", the one approach that uses them as instructions.

**Tokens by model** (failed attempts included)

| Approach | Role | Model | Calls | Tokens in | Tokens out | Paid |
| --- | --- | --- | --- | --- | --- | --- |
| Frontier direct | writer | openai: gpt-5.6-terra | 1 | 457 | 4184 | yes |
| Plan + tests + workers | planner | openai: gpt-5.6-terra | 1 | 527 | 6060 | yes |
| Plan + tests + workers | writer | free: openai/gpt-oss-120b | 2 | 7095 | 9048 | free |
| Cheapest first + self-tests | writer | free: openai/gpt-oss-120b | 2 | 1818 | 7208 | free |
| Cheapest first | writer | free: openai/gpt-oss-120b | 1 | 521 | 3443 | free |

Paid output tokens this run: 10244 (budget 10000).

All runs: **AI Triage: Show run report**.


## Files in this folder

- **Frontier direct**: 1-frontier-direct/. Built "a notifications package: templates.py with rend..." in notify (frontier direct): openai wrote it (+325 lines); graded by the hidden tests: 2/12 tests pass. Paid tokens 457 in / 4184 out. 40 s.
- **Plan + tests + workers**: 2-plan-tests-workers/. Built "a notifications package: templates.py with rend..." in notify (plan + tests + workers): openai wrote the plan and 12 tests, free implemented it (+246 lines), 12/12 tests pass. Paid tokens 527 in / 6060 out. 100 s.
- **Plan + key tests + workers**: nothing produced. Could not build "a notifications package: templates.py with rend..." in notify (plan + key tests + workers): no planner could run; no tier could run. No paid tokens. 0 s.
- **Plan + workers**: nothing produced. Could not build "a notifications package: templates.py with rend..." in notify (plan + workers): no planner could run; no tier could run. No paid tokens. 0 s.
- **Cheapest first + self-tests**: 5-cheapest-first-self-tests.last-failed-try/. Could not build "a notifications package: templates.py with rend..." in notify (cheapest first + self-tests): tried free. No paid tokens. 38 s.
- **Cheapest first**: 6-cheapest-first/. Built "a notifications package: templates.py with rend..." in notify (cheapest first): free wrote it (+276 lines); graded by the hidden tests: 1/13 tests pass. No paid tokens. 16 s.
- **tests.py**: the tests every approach was graded by
- **plan (with tests).md**: the plan written together with the tests
- **plan (plan only).md**: the short plan given to the plan + workers approach
- **plan (key tests).md** and **key tests.py**: the plan and the few tests the key-tests approach worked against

Each numbered folder holds every file of the package as that approach left it. To diff one file between approaches: select both copies in the Explorer, right-click, Compare Selected.
