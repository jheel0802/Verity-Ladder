# a notifications package: templates.py with render(template, context) that fills {name} placeholders, raises MissingField for unknown names, and supports {{ and }} as literal braces; channels.py with an abstract Channel (send(recipient, text)) and EmailChannel and SmsChannel that append to an in-memory outbox list; SMS splits text longer than 160 characters into parts prefixed "(1/3) ", counting the prefix in the 160; preferences.py with PreferenceStore for per-user opt-out by channel name and quiet hours given as start and end hours that may wrap past midnight; dispatcher.py with Dispatcher(channels, preferences, clock) where clock() returns the current datetime, and dispatch(user, template, context, channels=None) renders once, skips opted-out channels, holds messages during the user's quiet hours in a pending queue that flush_pending() sends once quiet hours end, retries a channel that raises up to 3 times and then records it in a failures list, and drops a repeat of the same user and text within 10 minutes; __init__.py exports the public names

Package: backend/blog/triage_lab/notify · 10/10/2026, 7:11:57 PM



**Comparison** (same hidden tests for all; paid output tokens in bold, since they cost the most)

| Approach | Result | Project tests | Hidden tests | Paid in / out | Free in / out | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Frontier direct | done at openai | 8/8 | 21/23 | 1216 / **3056** | 0 / 0 | - | 33 s |
| Free + project tests | done at free | 8/8 | 22/23 | 0 / **0** | 2623 / 7761 | - | 33 s |
| Free + project tests + self-tests | done at free | 8/8 | 22/23 | 0 / **0** | 1357 / 3682 | - | 17 s |
| Plan + free + project tests | done at free | 8/8 | 21/23 | 1198 / **3157** | 2045 / 3609 | - | 93 s |

Graded with b03_hidden_test.py, which no model saw.

**Tokens by model** (failed attempts included)

| Approach | Role | Model | Calls | Tokens in | Tokens out | Paid |
| --- | --- | --- | --- | --- | --- | --- |
| Frontier direct | writer | openai: gpt-5.6-terra | 1 | 1216 | 3056 | yes |
| Free + project tests | writer | free: openai/gpt-oss-120b | 2 | 2623 | 7761 | free |
| Free + project tests + self-tests | writer | free: openai/gpt-oss-120b | 1 | 1357 | 3682 | free |
| Plan + free + project tests | planner | openai: gpt-5.6-terra | 1 | 1198 | 3157 | yes |
| Plan + free + project tests | writer | free: openai/gpt-oss-120b | 1 | 2045 | 3609 | free |

Paid output tokens this run: 6213 (budget 15000).

All runs: **AI Triage: Show run report**.


## Files in this folder

- **Frontier direct**: 1-frontier-direct/. Built "a notifications package: templates.py with rend..." in notify (frontier direct): openai wrote it (+256 lines); graded by the hidden tests: 21/23 tests pass. Paid tokens 1216 in / 3056 out. 33 s.
- **Free + project tests**: 2-free-project-tests/. Built "a notifications package: templates.py with rend..." in notify (free + project tests): free wrote it (+215 lines); graded by the hidden tests: 22/23 tests pass. No paid tokens. 33 s.
- **Free + project tests + self-tests**: 3-free-project-tests-self-tests/. Built "a notifications package: templates.py with rend..." in notify (free + project tests + self-tests): free wrote it (+225 lines); graded by the hidden tests: 22/23 tests pass. No paid tokens. 17 s.
- **Plan + free + project tests**: 4-plan-free-project-tests/. Built "a notifications package: templates.py with rend..." in notify (plan + free + project tests): free wrote it (+209 lines); graded by the hidden tests: 21/23 tests pass. Paid tokens 1198 in / 3157 out. 93 s.
- graded with tests saved in b03_hidden_test.py

Each numbered folder holds every file of the package as that approach left it. To diff one file between approaches: select both copies in the Explorer, right-click, Compare Selected.
